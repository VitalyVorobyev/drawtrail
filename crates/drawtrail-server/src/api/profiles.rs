use axum::{
    Json,
    extract::{State, rejection::JsonRejection},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use sqlx::FromRow;
use utoipa::ToSchema;

use super::ActingProfile;
use crate::{
    dates::{DatePrecision, PartialDate},
    db,
    error::{ApiError, ErrorBody},
    state::AppState,
};

const MAX_NAME_CHARS: usize = 100;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum ProfileKind {
    Child,
    Adult,
}

impl ProfileKind {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Child => "child",
            Self::Adult => "adult",
        }
    }
}

/// A person who uses the app and may author works.
#[derive(Debug, Serialize, ToSchema)]
pub struct Profile {
    pub id: String,
    pub display_name: String,
    pub kind: ProfileKind,
    /// `YYYY-MM-DD`.
    #[schema(required = true)]
    pub birth_date: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct NewProfile {
    pub display_name: String,
    pub kind: ProfileKind,
    /// `YYYY-MM-DD`.
    pub birth_date: Option<String>,
}

#[derive(FromRow)]
struct ProfileRow {
    id: String,
    display_name: String,
    kind: String,
    birth_date: Option<String>,
    created_at: String,
}

impl ProfileRow {
    fn into_api(self) -> Result<Profile, ApiError> {
        let kind = match self.kind.as_str() {
            "child" => ProfileKind::Child,
            "adult" => ProfileKind::Adult,
            _ => return Err(ApiError::internal("profile", "unknown kind")),
        };
        Ok(Profile {
            id: self.id,
            display_name: self.display_name,
            kind,
            birth_date: self.birth_date,
            created_at: self.created_at,
        })
    }
}

#[utoipa::path(
    get,
    path = "/api/profiles",
    responses((status = 200, body = [Profile]), (status = 500, body = ErrorBody))
)]
pub async fn list_profiles(State(state): State<AppState>) -> Result<Json<Vec<Profile>>, ApiError> {
    let rows: Vec<ProfileRow> = sqlx::query_as(
        "SELECT id, display_name, kind, birth_date, created_at FROM profile ORDER BY id",
    )
    .fetch_all(&state.db)
    .await?;
    rows.into_iter()
        .map(ProfileRow::into_api)
        .collect::<Result<_, _>>()
        .map(Json)
}

#[utoipa::path(
    post,
    path = "/api/profiles",
    request_body = NewProfile,
    params(("X-Drawtrail-Profile" = Option<String>, Header, description = "Acting profile ID; defaults to the first profile")),
    responses((status = 201, body = Profile), (status = 400, body = ErrorBody), (status = 500, body = ErrorBody))
)]
pub async fn create_profile(
    State(state): State<AppState>,
    ActingProfile(acting): ActingProfile,
    body: Result<Json<NewProfile>, JsonRejection>,
) -> Result<(StatusCode, Json<Profile>), ApiError> {
    let Json(new) = body.map_err(|_| ApiError::invalid("body"))?;
    let display_name = new.display_name.trim();
    if display_name.is_empty() || display_name.chars().count() > MAX_NAME_CHARS {
        return Err(ApiError::invalid("display_name"));
    }
    if let Some(birth_date) = new.birth_date.as_deref()
        && PartialDate::new(Some(birth_date), DatePrecision::Day).is_err()
    {
        return Err(ApiError::invalid("birth_date"));
    }

    let id = db::new_id();
    sqlx::query(
        "INSERT INTO profile (id, display_name, kind, birth_date, created_by) VALUES (?1, ?2, ?3, ?4, ?5)",
    )
    .bind(&id)
    .bind(display_name)
    .bind(new.kind.as_str())
    .bind(&new.birth_date)
    .bind(&acting)
    .execute(&state.db)
    .await?;

    let row: ProfileRow = sqlx::query_as(
        "SELECT id, display_name, kind, birth_date, created_at FROM profile WHERE id = ?1",
    )
    .bind(&id)
    .fetch_one(&state.db)
    .await?;
    Ok((StatusCode::CREATED, Json(row.into_api()?)))
}
