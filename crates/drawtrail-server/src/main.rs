use std::process::ExitCode;

use drawtrail_server::{AppState, Config, app, openapi_json};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> ExitCode {
    match std::env::args().nth(1).as_deref() {
        None => match serve(Config::from_env()).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("drawtrail-server: {err}");
                ExitCode::FAILURE
            }
        },
        // Prints the OpenAPI document; `bun run api:generate` turns it into TypeScript types.
        Some("openapi") => {
            println!("{}", openapi_json());
            ExitCode::SUCCESS
        }
        Some(_) => {
            eprintln!("usage: drawtrail-server [openapi]");
            ExitCode::from(2)
        }
    }
}

async fn serve(config: Config) -> Result<(), Box<dyn std::error::Error>> {
    let state = AppState::open(&config.library_dir).await?;
    let listener = TcpListener::bind(&config.addr).await?;
    println!(
        "drawtrail-server listening on http://{} (library: {})",
        listener.local_addr()?,
        config.library_dir.display()
    );

    axum::serve(listener, app(state.clone()))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    state.close().await;
    Ok(())
}
