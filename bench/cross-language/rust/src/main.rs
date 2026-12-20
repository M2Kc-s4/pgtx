use axum::{extract::State, http::StatusCode, routing::get, Json, Router};
use deadpool_postgres::{Config, Pool, PoolConfig, Runtime};
use serde::Serialize;
use serde_json::json;
use std::sync::Arc;
use tokio_postgres::NoTls;

const SQL_SIMPLE: &str = "SELECT $1::int AS res";
const SQL_USERS10: &str = "SELECT id, name, balance FROM bench_users WHERE id > $1 ORDER BY id LIMIT 10";
const SQL_USERS100: &str = "SELECT id, name, balance FROM bench_users WHERE id > $1 ORDER BY id LIMIT 100";

const POOL_SIZE: usize = 20;

type Db = Arc<Pool>;
type BoxErr = Box<dyn std::error::Error + Send + Sync>;

#[derive(Serialize)]
struct SimpleResult {
    res: i32,
}

#[derive(Serialize)]
struct BenchUser {
    id: i32,
    name: String,
    balance: i32,
}

async fn query_simple(pool: &Pool, sql: &str) -> Result<Vec<SimpleResult>, BoxErr> {
    let client = pool.get().await?;
    let stmt = client.prepare_cached(sql).await?;
    let rows = client.query(&stmt, &[&0i32]).await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        out.push(SimpleResult {
            res: row.try_get::<_, Option<i32>>(0)?.unwrap_or(0),
        });
    }
    Ok(out)
}

async fn query_users(pool: &Pool, sql: &str) -> Result<Vec<BenchUser>, BoxErr> {
    let client = pool.get().await?;
    let stmt = client.prepare_cached(sql).await?;
    let rows = client.query(&stmt, &[&0i32]).await?;

    let mut out = Vec::with_capacity(rows.len());
    for row in &rows {
        out.push(BenchUser {
            id: row.try_get::<_, Option<i32>>(0)?.unwrap_or(0),
            name: row.try_get::<_, Option<String>>(1)?.unwrap_or_default(),
            balance: row.try_get::<_, Option<i32>>(2)?.unwrap_or(0),
        });
    }
    Ok(out)
}

async fn respond_simple(pool: &Pool, sql: &str) -> (StatusCode, Json<serde_json::Value>) {
    match query_simple(pool, sql).await {
        Ok(v) => (StatusCode::OK, Json(json!(v))),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

async fn respond_users(pool: &Pool, sql: &str) -> (StatusCode, Json<serde_json::Value>) {
    match query_users(pool, sql).await {
        Ok(v) => (StatusCode::OK, Json(json!(v))),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": e.to_string() })),
        ),
    }
}

#[tokio::main]
async fn main() {
    let env = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_string());

    let mut cfg = Config::new();
    cfg.host = Some(env("PGHOST", "localhost"));
    cfg.port = Some(env("PGPORT", "5432").parse().unwrap());
    cfg.user = Some(env("PGUSER", "postgres"));
    cfg.password = Some(env("PGPASSWORD", "postgres"));
    cfg.dbname = Some(env("PGDATABASE", "postgres"));
    cfg.pool = Some(PoolConfig::new(POOL_SIZE));

    let pool = cfg.create_pool(Some(Runtime::Tokio1), NoTls).unwrap();

    let mut warm = Vec::with_capacity(POOL_SIZE);
    for _ in 0..POOL_SIZE {
        warm.push(pool.get().await.unwrap());
    }
    for client in &warm {
        for sql in [SQL_SIMPLE, SQL_USERS10, SQL_USERS100] {
            client.prepare_cached(sql).await.unwrap();
        }
    }
    drop(warm);

    let db: Db = Arc::new(pool);
    let router = Router::new()
        .route("/", get(|| async { "ok" }))
        .route(
            "/tokio/simple",
            get(|State(p): State<Db>| async move { respond_simple(&p, SQL_SIMPLE).await }),
        )
        .route(
            "/tokio/users10",
            get(|State(p): State<Db>| async move { respond_users(&p, SQL_USERS10).await }),
        )
        .route(
            "/tokio/users100",
            get(|State(p): State<Db>| async move { respond_users(&p, SQL_USERS100).await }),
        )
        .with_state(db);

    let port = env("RUST_BENCH_PORT", "3002");
    println!("rust bench server on http://localhost:{port}");
    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}")).await.unwrap();
    axum::serve(listener, router).await.unwrap();
}