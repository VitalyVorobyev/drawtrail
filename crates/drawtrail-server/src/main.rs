use std::env;

use drawtrail_server::{DEFAULT_ADDR, app};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let addr = env::var("DRAWTRAIL_ADDR").unwrap_or_else(|_| DEFAULT_ADDR.to_owned());
    let listener = TcpListener::bind(&addr).await?;
    println!(
        "drawtrail-server listening on http://{}",
        listener.local_addr()?
    );

    axum::serve(listener, app())
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
}
