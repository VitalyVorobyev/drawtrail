//! Command-line tools of the server binary: export, restore, integrity check and database
//! snapshot. Each prints one JSON document on standard output and ends with status 0 when
//! all is well, 1 when the operation failed or found problems, 2 for wrong usage.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::{db, export, restore, state::DATABASE_FILE, verify};

pub const USAGE: &str = "usage: drawtrail-server [command]

  (no command)          run the server
  export --out <path>   write the library to a directory, or to a ZIP if the path ends in .zip
  restore --from <path> restore an export (directory or ZIP) as the library; it must not exist yet
  verify                check the library: database, every original, orphans
  snapshot --out <file> write a consistent copy of the database to a file
  backfill-dates        fill capture metadata and unknown artwork dates from EXIF in originals
  openapi               print the OpenAPI document

The library is the directory named by DRAWTRAIL_LIBRARY (default ./library).";

/// A tool to run instead of the server.
#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Export { out: PathBuf },
    Restore { from: PathBuf },
    Verify,
    Snapshot { out: PathBuf },
    BackfillDates,
}

/// Reads `name <flag> <value>` style arguments. `None` means wrong usage.
pub fn parse(command: &str, arguments: &[String]) -> Option<Command> {
    let value_of = |flag: &str| match arguments {
        [given, value] if given == flag && !value.is_empty() => Some(PathBuf::from(value)),
        _ => None,
    };
    match command {
        "export" => value_of("--out").map(|out| Command::Export { out }),
        "restore" => value_of("--from").map(|from| Command::Restore { from }),
        "snapshot" => value_of("--out").map(|out| Command::Snapshot { out }),
        "verify" if arguments.is_empty() => Some(Command::Verify),
        "backfill-dates" if arguments.is_empty() => Some(Command::BackfillDates),
        _ => None,
    }
}

fn failure(code: &str) -> (Value, bool) {
    (json!({ "ok": false, "code": code }), false)
}

async fn snapshot(library_dir: &Path, out: &Path) -> Result<(), &'static str> {
    let database = library_dir.join(DATABASE_FILE);
    if !database.is_file() {
        return Err("library_not_found");
    }
    if out.exists() {
        return Err("output_exists");
    }
    let target = out.to_str().ok_or("io")?;
    let pool = db::open_read_only(&database).await.map_err(|err| {
        eprintln!("snapshot: {err}");
        "database"
    })?;
    let made = sqlx::query("VACUUM INTO ?1")
        .bind(target)
        .execute(&pool)
        .await;
    pool.close().await;
    if let Err(err) = made {
        eprintln!("snapshot: {err}");
        let _ = std::fs::remove_file(out);
        return Err("database");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(err) = std::fs::set_permissions(out, std::fs::Permissions::from_mode(0o600)) {
            eprintln!("snapshot: permissions: {err}");
            let _ = std::fs::remove_file(out);
            return Err("io");
        }
    }
    Ok(())
}

/// Runs a tool against the library in `library_dir`. Returns the document to print and
/// whether all is well.
pub async fn run(command: Command, library_dir: &Path) -> (Value, bool) {
    match command {
        Command::Export { out } => {
            if !library_dir.join(DATABASE_FILE).is_file() {
                return failure("library_not_found");
            }
            match export::export_library(library_dir, &out).await {
                Ok(summary) => {
                    let mut document = serde_json::to_value(summary).expect("a summary serialises");
                    document["ok"] = Value::Bool(true);
                    (document, true)
                }
                Err(err) => {
                    eprintln!("export: {err}");
                    let mut document = json!({ "ok": false, "code": err.code() });
                    if let Some(sha256) = err.sha256() {
                        document["sha256"] = Value::String(sha256.to_owned());
                    }
                    (document, false)
                }
            }
        }
        Command::Restore { from } => {
            let report = restore::restore(&from, library_dir).await;
            let ok = report.ok;
            (
                serde_json::to_value(report).expect("a report serialises"),
                ok,
            )
        }
        Command::Verify => match verify::verify(library_dir).await {
            Ok(report) => {
                let ok = report.ok;
                (
                    serde_json::to_value(report).expect("a report serialises"),
                    ok,
                )
            }
            Err(err) => {
                eprintln!("verify: {err}");
                failure(err.code())
            }
        },
        Command::Snapshot { out } => match snapshot(library_dir, &out).await {
            Ok(()) => (json!({ "ok": true }), true),
            Err(code) => failure(code),
        },
        Command::BackfillDates => match crate::exif::backfill_dates(library_dir).await {
            Ok(report) => (
                serde_json::to_value(report).expect("a report serialises"),
                true,
            ),
            Err(code) => failure(code),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arguments(words: &[&str]) -> Vec<String> {
        words.iter().map(|word| (*word).to_owned()).collect()
    }

    #[test]
    fn commands_take_exactly_their_arguments() {
        assert_eq!(
            parse("export", &arguments(&["--out", "backup.zip"])),
            Some(Command::Export {
                out: PathBuf::from("backup.zip")
            })
        );
        assert_eq!(
            parse("restore", &arguments(&["--from", "backup"])),
            Some(Command::Restore {
                from: PathBuf::from("backup")
            })
        );
        assert_eq!(parse("verify", &[]), Some(Command::Verify));
        assert_eq!(parse("backfill-dates", &[]), Some(Command::BackfillDates));
        assert_eq!(parse("backfill-dates", &arguments(&["--dry-run"])), None);
        assert_eq!(parse("export", &[]), None);
        assert_eq!(parse("export", &arguments(&["--from", "x"])), None);
        assert_eq!(parse("verify", &arguments(&["--fix"])), None);
        assert_eq!(parse("serve", &[]), None);
    }
}
