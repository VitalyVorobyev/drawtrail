use std::process::ExitCode;

use drawtrail_server::{
    AppState, Config, app, cli, config::Role, openapi_json, sync, web::with_web_app,
};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> ExitCode {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    let Some((command, rest)) = arguments.split_first() else {
        return match serve().await {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("drawtrail-server: {err}");
                ExitCode::FAILURE
            }
        };
    };
    // Prints the OpenAPI document; `bun run api:generate` turns it into TypeScript types.
    if command == "openapi" && rest.is_empty() {
        println!("{}", openapi_json());
        return ExitCode::SUCCESS;
    }
    let Some(command) = cli::parse(command, rest) else {
        eprintln!("{}", cli::USAGE);
        return ExitCode::from(2);
    };
    let config = match Config::from_env() {
        Ok(config) => config,
        Err(err) => {
            eprintln!("drawtrail-server: {err}");
            return ExitCode::from(2);
        }
    };
    let (document, ok) = cli::run(command, &config.library_dir).await;
    println!(
        "{}",
        serde_json::to_string_pretty(&document).expect("a JSON document serialises")
    );
    if ok {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

/// Resolves when the process is asked to stop: Ctrl-C, or the service manager's SIGTERM.
async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        if let Ok(mut terminate) = signal(SignalKind::terminate()) {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = terminate.recv() => {}
            }
            return;
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

async fn serve() -> Result<(), Box<dyn std::error::Error>> {
    let config = Config::from_env()?;
    let mut state = AppState::open_as(&config.library_dir, &config.role).await?;
    state.allowed_hosts = config.allowed_hosts.clone();
    let listener = TcpListener::bind(&config.addr).await?;
    println!(
        "drawtrail-server listening on http://{} (library: {})",
        listener.local_addr()?,
        config.library_dir.display()
    );
    match &config.role {
        Role::Primary => println!("drawtrail-server: role primary"),
        Role::Replica(replica) => println!(
            "drawtrail-server: role replica, read-only, pulling every {} s",
            replica.interval.as_secs()
        ),
    }

    let router = match &config.web_dir {
        Some(web_dir) => {
            println!(
                "drawtrail-server serving the web app from {}",
                web_dir.display()
            );
            with_web_app(state.clone(), web_dir)
        }
        None => {
            println!("drawtrail-server: no web app directory, serving the API only");
            app(state.clone())
        }
    };
    let timer = sync::spawn_timer(state.clone());
    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    if let Some(timer) = timer {
        // An interrupted pull leaves the database as it was (ADR 0012).
        timer.abort();
        let _ = timer.await;
    }
    state.close().await;
    Ok(())
}
