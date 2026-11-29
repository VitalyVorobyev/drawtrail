//! Table rows as plain JSON objects, column name to value. The export manifest is made of
//! these, and the tests compare libraries with them.
//!
//! Nothing here knows a table's columns: they are read from the schema, so a migration that
//! adds a column or a table needs no change in this file.

use std::collections::BTreeMap;

use serde_json::{Map, Number, Value};
use sqlx::{
    AssertSqlSafe, Column, Row as _, SqliteConnection, TypeInfo, ValueRef, sqlite::SqliteRow,
};

use crate::db;

/// One row: column name to text, integer, real or null.
pub type Row = Map<String, Value>;

/// Every row of a table, in primary-key order.
pub async fn rows(connection: &mut SqliteConnection, table: &str) -> Result<Vec<Row>, sqlx::Error> {
    let key: Vec<String> =
        sqlx::query_scalar("SELECT name FROM pragma_table_info(?1) WHERE pk > 0 ORDER BY pk")
            .bind(table)
            .fetch_all(&mut *connection)
            .await?;
    let order = if key.is_empty() {
        "rowid".to_owned()
    } else {
        key.iter()
            .map(|column| format!("\"{column}\""))
            .collect::<Vec<_>>()
            .join(", ")
    };
    // `table` comes from `db::CONTENT_TABLES` and the key from the schema, never from a request.
    sqlx::query(AssertSqlSafe(format!(
        "SELECT * FROM \"{table}\" ORDER BY {order}"
    )))
    .fetch_all(connection)
    .await?
    .iter()
    .map(row_to_json)
    .collect()
}

/// Every content table of a database, by table name.
pub async fn all_tables(
    connection: &mut SqliteConnection,
) -> Result<BTreeMap<String, Vec<Row>>, sqlx::Error> {
    let mut tables = BTreeMap::new();
    for table in db::CONTENT_TABLES {
        tables.insert(table.to_owned(), rows(connection, table).await?);
    }
    Ok(tables)
}

fn row_to_json(row: &SqliteRow) -> Result<Row, sqlx::Error> {
    let mut out = Row::new();
    for column in row.columns() {
        let index = column.ordinal();
        let raw = row.try_get_raw(index)?;
        let value = if raw.is_null() {
            Value::Null
        } else {
            match raw.type_info().name() {
                "INTEGER" => Value::Number(row.try_get::<i64, _>(index)?.into()),
                "TEXT" => Value::String(row.try_get(index)?),
                "REAL" => Number::from_f64(row.try_get(index)?).map_or(Value::Null, Value::Number),
                // No table stores blobs (ADR 0003); one appearing is a schema change to handle here.
                other => {
                    return Err(sqlx::Error::ColumnDecode {
                        index: column.name().to_owned(),
                        source: format!("unsupported column type {other}").into(),
                    });
                }
            }
        };
        out.insert(column.name().to_owned(), value);
    }
    Ok(out)
}

/// Why a row could not be written.
#[derive(Debug)]
pub enum InsertError {
    /// The row has a column this schema does not know.
    UnknownColumn,
    /// A value is neither text, a number nor null.
    UnsupportedValue,
    /// The database refused the row: a type, check or uniqueness rule.
    Rejected(sqlx::Error),
}

/// Inserts one row. `known_columns` are the table's columns; columns the row lacks take
/// their defaults, which is how a manifest written before a column existed is read.
pub async fn insert(
    connection: &mut SqliteConnection,
    table: &str,
    known_columns: &[String],
    row: &Row,
) -> Result<(), InsertError> {
    if row.keys().any(|column| !known_columns.contains(column)) {
        return Err(InsertError::UnknownColumn);
    }
    let columns = row
        .keys()
        .map(|column| format!("\"{column}\""))
        .collect::<Vec<_>>()
        .join(", ");
    let placeholders = vec!["?"; row.len()].join(", ");
    // Table and column names were both checked against the schema above.
    let sql = if row.is_empty() {
        format!("INSERT INTO \"{table}\" DEFAULT VALUES")
    } else {
        format!("INSERT INTO \"{table}\" ({columns}) VALUES ({placeholders})")
    };
    let mut query = sqlx::query(AssertSqlSafe(sql));
    for value in row.values() {
        query = match value {
            Value::Null => query.bind(None::<String>),
            Value::String(text) => query.bind(text.clone()),
            Value::Number(number) => match (number.as_i64(), number.as_f64()) {
                (Some(integer), _) => query.bind(integer),
                (None, Some(real)) => query.bind(real),
                (None, None) => return Err(InsertError::UnsupportedValue),
            },
            Value::Bool(_) | Value::Array(_) | Value::Object(_) => {
                return Err(InsertError::UnsupportedValue);
            }
        };
    }
    query
        .execute(connection)
        .await
        .map(|_| ())
        .map_err(InsertError::Rejected)
}
