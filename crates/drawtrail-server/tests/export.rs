//! Export, restore and integrity check (M1-11, M1-13, ADR 0008): a generated library with
//! every kind of row goes out and comes back equal, and archives that are damaged, cut
//! short or try to leave their directory are refused without leaving anything behind.

mod common;

use std::{
    io::Write,
    path::{Path, PathBuf},
};

use axum::http::{StatusCode, header};
use common::*;
use drawtrail_server::{
    AppState,
    cli::{self, Command},
    db::CONTENT_TABLES,
    export::MANIFEST_VERSION,
    media::MediaStore,
    restore::{RestoreReport, restore},
    verify::verify,
};
use serde_json::{Value, json};
use tempfile::TempDir;
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

/// A populated library and its export as a directory.
struct Fixture {
    root: TempDir,
    library: PathBuf,
    export: PathBuf,
}

async fn fixture() -> Fixture {
    let root = TempDir::new().unwrap();
    let library = root.path().join("library");
    let state = AppState::open(&library).await.unwrap();
    populate(&state).await;
    state.close().await;
    let export = root.path().join("export");
    let (document, ok) = cli::run(
        Command::Export {
            out: export.clone(),
        },
        &library,
    )
    .await;
    assert!(ok, "{document}");
    Fixture {
        root,
        library,
        export,
    }
}

fn codes(report: &RestoreReport) -> Vec<&'static str> {
    report.problems.iter().map(|problem| problem.code).collect()
}

/// Nothing of a refused restore remains: no library, no staging directory.
#[track_caller]
fn assert_nothing_left(parent: &Path, target: &Path) {
    assert!(!target.exists(), "a refused restore left a library");
    for entry in std::fs::read_dir(parent).unwrap() {
        let name = entry.unwrap().file_name();
        assert!(
            !name.to_string_lossy().starts_with(".drawtrail-restore-"),
            "a refused restore left its staging directory"
        );
    }
}

fn read_manifest(export: &Path) -> Value {
    serde_json::from_slice(&std::fs::read(export.join("manifest.json")).unwrap()).unwrap()
}

fn write_manifest(export: &Path, manifest: &Value) {
    std::fs::write(
        export.join("manifest.json"),
        serde_json::to_vec_pretty(manifest).unwrap(),
    )
    .unwrap();
}

fn first_original(export: &Path) -> PathBuf {
    let mut files = files_under(&export.join("originals"));
    files.sort();
    files.remove(0)
}

/// The rows as a restore must reproduce them: everything, except that no PIN comes back.
async fn expected_rows(library: &Path) -> std::collections::BTreeMap<String, Vec<Row>> {
    let mut rows = table_rows(library).await;
    for profile in rows.get_mut("profile").unwrap() {
        profile.insert("pin_hash".to_owned(), Value::Null);
    }
    rows
}

type Row = drawtrail_server::dump::Row;

#[tokio::test]
async fn a_library_with_every_kind_of_row_round_trips_through_a_zip() {
    let fixture = fixture().await;
    let source_rows = table_rows(&fixture.library).await;
    for table in CONTENT_TABLES {
        assert!(!source_rows[table].is_empty(), "the fixture has no {table}");
    }
    assert!(
        source_rows["profile"]
            .iter()
            .any(|profile| profile["pin_hash"].is_string())
    );
    assert!(
        source_rows["page"]
            .iter()
            .any(|page| page["correction"].is_string())
    );

    let archive = fixture.root.path().join("backup.zip");
    let (exported, ok) = cli::run(
        Command::Export {
            out: archive.clone(),
        },
        &fixture.library,
    )
    .await;
    assert!(ok, "{exported}");
    assert_eq!(exported["manifest_version"], MANIFEST_VERSION);
    assert_eq!(exported["library_id"], source_rows["library"][0]["id"]);

    let restored = fixture.root.path().join("restored");
    let (report, ok) = cli::run(Command::Restore { from: archive }, &restored).await;
    assert!(ok, "{report}");
    assert_eq!(report["problems"], json!([]));
    assert_eq!(report["originals"], exported["originals"]);
    assert_eq!(report["bytes"], exported["bytes"]);

    // Rows: identical, stable IDs and timestamps included.
    assert_eq!(
        table_rows(&restored).await,
        expected_rows(&fixture.library).await
    );
    // Bytes: every original, byte for byte, and read-only again.
    let files = originals(&restored);
    assert_eq!(files, originals(&fixture.library));
    assert!(files.len() >= 6);
    for path in files_under(&restored.join("originals")) {
        assert!(std::fs::metadata(path).unwrap().permissions().readonly());
    }

    // The integrity check agrees, and the server opens the restored library as it is.
    let (checked, ok) = cli::run(Command::Verify, &restored).await;
    assert!(ok, "{checked}");
    assert_eq!(checked["originals_verified"], exported["originals"]);
    assert_eq!(checked["orphans"], json!([]));

    let state = AppState::open(&restored).await.unwrap();
    let wall = get(&state, "/api/artworks").await.expect(StatusCode::OK);
    assert_eq!(wall["items"].as_array().unwrap().len(), 2);
    let library = get(&state, "/api/library").await.expect(StatusCode::OK);
    assert_eq!(library["id"], source_rows["library"][0]["id"]);
    let profiles = get(&state, "/api/profiles").await.expect(StatusCode::OK);
    assert!(
        profiles
            .as_array()
            .unwrap()
            .iter()
            .all(|profile| profile["has_pin"] == false)
    );
    state.close().await;
    // Opening it changed no row.
    assert_eq!(
        table_rows(&restored).await,
        expected_rows(&fixture.library).await
    );
}

#[tokio::test]
async fn a_directory_export_is_plain_files_and_restores_too() {
    let fixture = fixture().await;
    let manifest = read_manifest(&fixture.export);
    assert_eq!(manifest["format"], "drawtrail-export");
    assert_eq!(manifest["manifest_version"], 1);
    assert_eq!(manifest["pin_hashes"], "omitted");
    assert!(manifest["exported_at"].is_string());
    assert!(manifest["app_version"].is_string());
    // No PIN hash anywhere in the document.
    assert!(
        !std::fs::read_to_string(fixture.export.join("manifest.json"))
            .unwrap()
            .contains("\"pin_hash\"")
    );

    // Readable without DrawTrail: each file is named by the SHA-256 of its bytes.
    let listed = manifest["originals"].as_array().unwrap();
    for original in listed {
        let hash = original["sha256"].as_str().unwrap();
        assert_eq!(original["path"], format!("originals/{hash}"));
        let bytes = std::fs::read(fixture.export.join("originals").join(hash)).unwrap();
        assert_eq!(sha256_hex(&bytes), hash);
        assert_eq!(original["size_bytes"], bytes.len());
    }
    assert_eq!(
        listed.len(),
        files_under(&fixture.export.join("originals")).len()
    );
    // No derivatives.
    assert!(!fixture.export.join("derived").exists());

    // Exporting over something that exists is refused.
    let (again, ok) = cli::run(
        Command::Export {
            out: fixture.export.clone(),
        },
        &fixture.library,
    )
    .await;
    assert!(!ok);
    assert_eq!(again["code"], "output_exists");

    // An empty directory is as good a target as a missing one.
    let restored = fixture.root.path().join("restored");
    std::fs::create_dir(&restored).unwrap();
    let report = restore(&fixture.export, &restored).await;
    assert!(report.ok, "{:?}", report.problems);
    assert_eq!(
        table_rows(&restored).await,
        expected_rows(&fixture.library).await
    );
    assert_eq!(originals(&restored), originals(&fixture.library));

    // And a second restore onto it is refused, leaving it alone.
    let second = restore(&fixture.export, &restored).await;
    assert_eq!(codes(&second), ["library_not_empty"]);
    assert_eq!(originals(&restored), originals(&fixture.library));
}

#[tokio::test]
async fn an_adult_downloads_the_export_from_the_browser() {
    let root = TempDir::new().unwrap();
    let library = root.path().join("library");
    let state = AppState::open(&library).await.unwrap();
    populate(&state).await;
    let profiles = get(&state, "/api/profiles").await.json();
    let child = profiles
        .as_array()
        .unwrap()
        .iter()
        .find(|profile| profile["kind"] == "child")
        .map(id)
        .unwrap();
    let adult = default_profile(&state).await;

    call(
        &state,
        axum::http::Method::GET,
        "/api/export",
        Some(&child),
        None,
    )
    .await
    .expect_error(StatusCode::FORBIDDEN, "adult_required");
    get(&state, &format!("/api/export?profile={child}"))
        .await
        .expect_error(StatusCode::FORBIDDEN, "adult_required");
    get(&state, "/api/export?profile=nobody")
        .await
        .expect_error(StatusCode::BAD_REQUEST, "unknown_profile");

    let download = get(&state, &format!("/api/export?profile={adult}")).await;
    assert_eq!(download.status, StatusCode::OK);
    assert_eq!(download.header(header::CONTENT_TYPE), "application/zip");
    let disposition = download.header(header::CONTENT_DISPOSITION);
    assert!(
        disposition.starts_with("attachment; filename=\"drawtrail-export-"),
        "{disposition}"
    );
    state.close().await;

    let archive = root.path().join("download.zip");
    std::fs::write(&archive, &download.body).unwrap();
    let restored = root.path().join("restored");
    let report = restore(&archive, &restored).await;
    assert!(report.ok, "{:?}", report.problems);
    assert_eq!(table_rows(&restored).await, expected_rows(&library).await);
    assert_eq!(originals(&restored), originals(&library));
}

/// Changes a copy of the good export and expects the restore to refuse it with `code`.
async fn refused(fixture: &Fixture, name: &str, code: &str, damage: impl FnOnce(&Path)) {
    let copy = fixture.root.path().join(format!("export-{name}"));
    copy_dir(&fixture.export, &copy);
    damage(&copy);
    let target = fixture.root.path().join(format!("restored-{name}"));
    let report = restore(&copy, &target).await;
    assert!(!report.ok, "{name}");
    assert!(
        codes(&report).contains(&code),
        "{name}: expected {code}, got {:?}",
        report.problems
    );
    assert_nothing_left(fixture.root.path(), &target);
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to.join("originals")).unwrap();
    std::fs::copy(from.join("manifest.json"), to.join("manifest.json")).unwrap();
    for file in files_under(&from.join("originals")) {
        std::fs::copy(&file, to.join("originals").join(file.file_name().unwrap())).unwrap();
    }
}

#[tokio::test]
async fn damaged_and_dishonest_exports_are_refused_and_leave_nothing() {
    let fixture = fixture().await;

    refused(&fixture, "flipped", "checksum_mismatch", |export| {
        let file = first_original(export);
        let mut bytes = std::fs::read(&file).unwrap();
        let middle = bytes.len() / 2;
        bytes[middle] ^= 0x01;
        std::fs::write(&file, bytes).unwrap();
    })
    .await;
    refused(&fixture, "short", "size_mismatch", |export| {
        let file = first_original(export);
        let bytes = std::fs::read(&file).unwrap();
        std::fs::write(&file, &bytes[..bytes.len() - 10]).unwrap();
    })
    .await;
    refused(&fixture, "long", "size_mismatch", |export| {
        let file = first_original(export);
        let mut bytes = std::fs::read(&file).unwrap();
        bytes.extend_from_slice(b"appended");
        std::fs::write(&file, bytes).unwrap();
    })
    .await;
    refused(&fixture, "gone", "original_missing", |export| {
        std::fs::remove_file(first_original(export)).unwrap();
    })
    .await;
    refused(&fixture, "extra", "unexpected_original", |export| {
        let bytes = b"not in the manifest";
        std::fs::write(export.join("originals").join(sha256_hex(bytes)), bytes).unwrap();
    })
    .await;
    refused(&fixture, "stowaway", "unexpected_entry", |export| {
        std::fs::write(export.join("originals").join("notes.txt"), b"x").unwrap();
    })
    .await;
    refused(&fixture, "no-manifest", "manifest_missing", |export| {
        std::fs::remove_file(export.join("manifest.json")).unwrap();
    })
    .await;
    refused(&fixture, "half-manifest", "manifest_invalid", |export| {
        let bytes = std::fs::read(export.join("manifest.json")).unwrap();
        std::fs::write(export.join("manifest.json"), &bytes[..bytes.len() / 2]).unwrap();
    })
    .await;
    refused(&fixture, "other-format", "manifest_invalid", |export| {
        write_manifest(export, &json!({ "manifest_version": 1 }));
    })
    .await;
    refused(
        &fixture,
        "newer",
        "unsupported_manifest_version",
        |export| {
            let mut manifest = read_manifest(export);
            manifest["manifest_version"] = json!(MANIFEST_VERSION + 1);
            write_manifest(export, &manifest);
        },
    )
    .await;
    refused(
        &fixture,
        "newer-schema",
        "unsupported_schema_version",
        |export| {
            let mut manifest = read_manifest(export);
            manifest["schema_version"] = json!(9999);
            write_manifest(export, &manifest);
        },
    )
    .await;
    refused(&fixture, "escaping-path", "unsafe_path", |export| {
        let mut manifest = read_manifest(export);
        manifest["originals"][0]["path"] = json!("../../outside");
        write_manifest(export, &manifest);
    })
    .await;
    refused(&fixture, "bad-hash", "manifest_invalid", |export| {
        let mut manifest = read_manifest(export);
        manifest["originals"][0]["sha256"] = json!("../../../../outside");
        write_manifest(export, &manifest);
    })
    .await;
    refused(&fixture, "orphan-rows", "broken_reference", |export| {
        let mut manifest = read_manifest(export);
        manifest["tables"]["artwork"]
            .as_array_mut()
            .unwrap()
            .remove(0);
        write_manifest(export, &manifest);
    })
    .await;
    refused(
        &fixture,
        "rows-without-bytes",
        "asset_without_original",
        |export| {
            let mut manifest = read_manifest(export);
            let removed = manifest["originals"].as_array_mut().unwrap().remove(0);
            std::fs::remove_file(
                export
                    .join("originals")
                    .join(removed["sha256"].as_str().unwrap()),
            )
            .unwrap();
            write_manifest(export, &manifest);
        },
    )
    .await;
    refused(&fixture, "unknown-table", "unknown_table", |export| {
        let mut manifest = read_manifest(export);
        manifest["tables"]["sqlite_master"] = json!([{ "name": "x" }]);
        write_manifest(export, &manifest);
    })
    .await;
    refused(&fixture, "unknown-column", "unknown_column", |export| {
        let mut manifest = read_manifest(export);
        manifest["tables"]["tag"][0]["id\" = 1; --"] = json!("x");
        write_manifest(export, &manifest);
    })
    .await;
    refused(&fixture, "bad-row", "invalid_row", |export| {
        let mut manifest = read_manifest(export);
        manifest["tables"]["profile"][0]["kind"] = json!("robot");
        write_manifest(export, &manifest);
    })
    .await;
    refused(&fixture, "unsafe-html-mime", "invalid_row", |export| {
        let mut manifest = read_manifest(export);
        manifest["tables"]["media_asset"][0]["mime_type"] = json!("text/html");
        write_manifest(export, &manifest);
    })
    .await;
    refused(&fixture, "unsafe-svg-mime", "invalid_row", |export| {
        let mut manifest = read_manifest(export);
        manifest["tables"]["media_asset"][0]["mime_type"] = json!("image/svg+xml");
        write_manifest(export, &manifest);
    })
    .await;
    refused(&fixture, "pin-hash-in-manifest", "invalid_row", |export| {
        let mut manifest = read_manifest(export);
        manifest["tables"]["profile"][0]["pin_hash"] = json!("argon2id-v1$00$00");
        write_manifest(export, &manifest);
    })
    .await;
    #[cfg(unix)]
    refused(&fixture, "symlink", "unsafe_path", |export| {
        let file = first_original(export);
        let outside = export.parent().unwrap().join("outside-target");
        std::fs::rename(&file, &outside).unwrap();
        std::os::unix::fs::symlink(&outside, &file).unwrap();
    })
    .await;

    // A problem report names what is wrong, as data.
    let copy = fixture.root.path().join("export-report");
    copy_dir(&fixture.export, &copy);
    let file = first_original(&copy);
    std::fs::write(&file, b"replaced").unwrap();
    let report = restore(&copy, &fixture.root.path().join("restored-report")).await;
    let report = serde_json::to_value(report).unwrap();
    assert_eq!(report["ok"], false);
    assert_eq!(report["manifest_version"], 1);
    assert_eq!(
        report["problems"],
        json!([{
            "code": "size_mismatch",
            "path": format!("originals/{}", file.file_name().unwrap().to_str().unwrap()),
        }])
    );

    // The source of all these copies is still good.
    let target = fixture.root.path().join("restored-good");
    assert!(restore(&fixture.export, &target).await.ok);
}

/// A ZIP of the good export with extra entries, written entry by entry.
fn zip_with(export: &Path, out: &Path, extra: impl FnOnce(&mut ZipWriter<std::fs::File>)) {
    let mut zip = ZipWriter::new(std::fs::File::create(out).unwrap());
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    zip.start_file("manifest.json", stored).unwrap();
    zip.write_all(&std::fs::read(export.join("manifest.json")).unwrap())
        .unwrap();
    for file in files_under(&export.join("originals")) {
        let name = format!("originals/{}", file.file_name().unwrap().to_str().unwrap());
        zip.start_file(name, stored).unwrap();
        zip.write_all(&std::fs::read(file).unwrap()).unwrap();
    }
    extra(&mut zip);
    zip.finish().unwrap();
}

#[tokio::test]
async fn truncated_corrupted_and_path_escaping_zips_are_refused() {
    let fixture = fixture().await;
    let root = fixture.root.path();
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);

    // A hand-made ZIP of the same content restores: the format does not depend on our writer.
    let good = root.join("good.zip");
    zip_with(&fixture.export, &good, |_| {});
    let report = restore(&good, &root.join("restored-good")).await;
    assert!(report.ok, "{:?}", report.problems);
    let good_bytes = std::fs::read(&good).unwrap();

    // Cut short at several points: the directory at the end is lost, or the tail of it.
    for (name, keep) in [
        ("cut-half", good_bytes.len() / 2),
        ("cut-tail", good_bytes.len() - 30),
        ("cut-byte", good_bytes.len() - 1),
        ("empty", 0),
    ] {
        let archive = root.join(format!("{name}.zip"));
        std::fs::write(&archive, &good_bytes[..keep]).unwrap();
        let target = root.join(format!("restored-{name}"));
        let report = restore(&archive, &target).await;
        assert_eq!(codes(&report), ["archive_unreadable"], "{name}");
        assert_nothing_left(root, &target);
    }

    // One bit flipped inside a stored file: its own checksum catches it.
    let victim = std::fs::read(first_original(&fixture.export)).unwrap();
    let at = good_bytes
        .windows(victim.len())
        .position(|window| window == victim)
        .expect("stored files appear as they are");
    let mut flipped = good_bytes.clone();
    flipped[at + victim.len() / 2] ^= 0x10;
    let archive = root.join("flipped.zip");
    std::fs::write(&archive, flipped).unwrap();
    let target = root.join("restored-flipped");
    let report = restore(&archive, &target).await;
    assert!(!report.ok);
    assert!(
        codes(&report)
            .iter()
            .all(|code| ["archive_corrupt", "checksum_mismatch"].contains(code)),
        "{:?}",
        report.problems
    );
    assert_nothing_left(root, &target);

    // Entries that try to leave the archive, by every route.
    let escapes: [(&str, &str); 5] = [
        ("dotdot", "../escaped.txt"),
        ("deep-dotdot", "originals/../../escaped.txt"),
        ("absolute", "/tmp/drawtrail-escaped.txt"),
        ("backslash", "..\\escaped.txt"),
        ("drive", "C:/escaped.txt"),
    ];
    for (name, entry) in escapes {
        let archive = root.join(format!("{name}.zip"));
        zip_with(&fixture.export, &archive, |zip| {
            zip.start_file(entry, stored).unwrap();
            zip.write_all(b"escaped").unwrap();
        });
        let target = root.join(format!("restored-{name}"));
        let report = restore(&archive, &target).await;
        assert_eq!(codes(&report), ["unsafe_path"], "{name}");
        assert_eq!(report.problems[0].path.as_deref(), Some(entry));
        assert_nothing_left(root, &target);
    }
    assert!(!root.join("escaped.txt").exists());
    assert!(!root.parent().unwrap().join("escaped.txt").exists());
    assert!(!Path::new("/tmp/drawtrail-escaped.txt").exists());

    // A symbolic link in place of a file.
    let archive = root.join("symlink.zip");
    zip_with(&fixture.export, &archive, |zip| {
        zip.add_symlink("originals/link", "/etc/hosts", SimpleFileOptions::default())
            .unwrap();
    });
    let target = root.join("restored-symlink");
    let report = restore(&archive, &target).await;
    assert_eq!(codes(&report), ["unsafe_path"]);
    assert_nothing_left(root, &target);

    // Something that is not an archive at all, and something that is not there.
    let archive = root.join("text.zip");
    std::fs::write(&archive, b"this is not a zip file").unwrap();
    assert_eq!(
        codes(&restore(&archive, &root.join("restored-text")).await),
        ["archive_unreadable"]
    );
    assert_eq!(
        codes(&restore(&root.join("absent.zip"), &root.join("restored-absent")).await),
        ["archive_unreadable"]
    );
}

#[tokio::test]
async fn the_integrity_check_finds_missing_corrupt_and_orphan_files() {
    let fixture = fixture().await;
    let clean = verify(&fixture.library).await.unwrap();
    assert!(clean.ok);
    assert_eq!(clean.originals_expected, clean.originals_verified);
    assert!(clean.missing.is_empty() && clean.corrupt.is_empty() && clean.orphans.is_empty());

    // An orphan is reported and is not a failure.
    let store = MediaStore::at(&fixture.library);
    let orphan_bytes = b"left behind by an interrupted import";
    let orphan = sha256_hex(orphan_bytes);
    let orphan_path = store.original_path(&orphan);
    std::fs::create_dir_all(orphan_path.parent().unwrap()).unwrap();
    std::fs::write(&orphan_path, orphan_bytes).unwrap();
    std::fs::write(fixture.library.join("originals").join("stray.txt"), b"x").unwrap();
    let report = verify(&fixture.library).await.unwrap();
    assert!(report.ok);
    assert_eq!(report.orphans, std::slice::from_ref(&orphan));
    assert_eq!(report.stray_files, ["stray.txt"]);

    // A file that lost a bit, and a file that is gone.
    let mut hashes: Vec<String> = originals(&fixture.library)
        .into_keys()
        .filter(|hash| *hash != orphan)
        .collect();
    hashes.sort();
    let (damaged, removed) = (hashes[0].clone(), hashes[1].clone());
    let path = store.original_path(&damaged);
    let mut bytes = std::fs::read(&path).unwrap();
    bytes[0] ^= 0x80;
    let mut permissions = std::fs::metadata(&path).unwrap().permissions();
    #[allow(clippy::permissions_set_readonly_false)]
    permissions.set_readonly(false);
    std::fs::set_permissions(&path, permissions).unwrap();
    std::fs::write(&path, bytes).unwrap();
    std::fs::remove_file(store.original_path(&removed)).unwrap();

    let (report, ok) = cli::run(Command::Verify, &fixture.library).await;
    assert!(!ok);
    assert_eq!(report["ok"], false);
    assert_eq!(report["corrupt"], json!([damaged]));
    assert_eq!(report["missing"], json!([removed]));
    assert_eq!(report["orphans"], json!([orphan]));
    assert_eq!(report["database_ok"], true);

    // An export refuses to pass damage on.
    let (exported, ok) = cli::run(
        Command::Export {
            out: fixture.root.path().join("damaged.zip"),
        },
        &fixture.library,
    )
    .await;
    assert!(!ok);
    assert!(
        ["original_corrupt", "original_missing"].contains(&exported["code"].as_str().unwrap()),
        "{exported}"
    );
    assert!(!fixture.root.path().join("damaged.zip").exists());
    assert!(!fixture.root.path().join("damaged.zip.partial").exists());

    // No library, no report.
    let (absent, ok) = cli::run(Command::Verify, &fixture.root.path().join("nowhere")).await;
    assert!(!ok);
    assert_eq!(absent["code"], "library_not_found");
    assert!(!fixture.root.path().join("nowhere").exists());
}

#[tokio::test]
async fn a_database_snapshot_is_a_complete_copy() {
    let fixture = fixture().await;
    let out = fixture.root.path().join("copy").join("drawtrail.sqlite");
    std::fs::create_dir_all(out.parent().unwrap()).unwrap();
    let (document, ok) = cli::run(Command::Snapshot { out: out.clone() }, &fixture.library).await;
    assert!(ok, "{document}");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&out).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "snapshot must be owner-only readable");
    }
    assert_eq!(
        table_rows(out.parent().unwrap()).await,
        table_rows(&fixture.library).await
    );
    let (again, ok) = cli::run(Command::Snapshot { out }, &fixture.library).await;
    assert!(!ok);
    assert_eq!(again["code"], "output_exists");
}

#[tokio::test]
async fn tags_come_back_with_colour_cover_and_the_ones_nothing_carries() {
    let fixture = fixture().await;
    let manifest = read_manifest(&fixture.export);
    let tags = manifest["tables"]["tag"].as_array().unwrap();
    let paper = tags.iter().find(|tag| tag["label"] == "Paper").unwrap();
    assert_eq!(paper["color"], "teal");
    assert!(paper["cover_artwork_id"].is_string());
    assert!(tags.iter().any(|tag| tag["label"] == "leftover"));

    let restored = fixture.root.path().join("restored");
    let report = restore(&fixture.export, &restored).await;
    assert!(report.ok, "{:?}", report.problems);
    let state = AppState::open(&restored).await.unwrap();
    let listed = get(&state, "/api/tags").await.expect(StatusCode::OK);
    let summary: Vec<(&str, u64, &str)> = listed
        .as_array()
        .unwrap()
        .iter()
        .map(|tag| {
            (
                tag["label"].as_str().unwrap(),
                tag["artwork_count"].as_u64().unwrap(),
                tag["color"].as_str().unwrap_or("-"),
            )
        })
        .collect();
    assert_eq!(
        summary,
        [
            ("Dragons", 1, "-"),
            ("leftover", 0, "-"),
            ("Paper", 2, "teal"),
            ("sea", 1, "-"),
        ]
    );
    assert_eq!(listed[2]["cover_artwork_id"], paper["cover_artwork_id"]);
    assert_eq!(listed[2]["cover"]["artwork_id"], paper["cover_artwork_id"]);
    state.close().await;

    // An export written before tags had a colour or a cover has neither column. It is the
    // same manifest version and restores, with tags as they were then.
    let old = fixture.root.path().join("export-old");
    copy_dir(&fixture.export, &old);
    let mut manifest = read_manifest(&old);
    manifest["library"]["schema_version"] = json!(2);
    for tag in manifest["tables"]["tag"].as_array_mut().unwrap() {
        let tag = tag.as_object_mut().unwrap();
        tag.remove("color");
        tag.remove("cover_artwork_id");
    }
    write_manifest(&old, &manifest);
    let from_old = fixture.root.path().join("restored-old");
    let report = restore(&old, &from_old).await;
    assert!(report.ok, "{:?}", report.problems);
    let rows = table_rows(&from_old).await;
    assert_eq!(rows["tag"].len(), 4);
    assert!(
        rows["tag"]
            .iter()
            .all(|tag| tag["color"].is_null() && tag["cover_artwork_id"].is_null())
    );
    assert_eq!(
        rows["artwork_tag"],
        table_rows(&fixture.library).await["artwork_tag"]
    );

    // A cover that names no artwork is a broken reference like any other.
    refused(&fixture, "cover", "broken_reference", |export| {
        let mut manifest = read_manifest(export);
        manifest["tables"]["tag"][0]["cover_artwork_id"] =
            json!("0190a000-0000-7000-8000-000000000000");
        write_manifest(export, &manifest);
    })
    .await;
}
