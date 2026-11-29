//! Profiles: who uses the app (ADR 0007). No accounts; adults may set a PIN that guards
//! destructive actions.

use axum::{
    Json,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, SqlitePool};
use utoipa::ToSchema;

use super::{ActingProfile, conflict, forbidden, json_body, nullable, parse_id};
use crate::{
    dates::{DatePrecision, PartialDate},
    db,
    error::{ApiError, ErrorBody},
    pin,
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
    /// Whether a PIN is set. The PIN itself is never returned.
    pub has_pin: bool,
    pub created_at: String,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct NewProfile {
    pub display_name: String,
    pub kind: ProfileKind,
    /// `YYYY-MM-DD`.
    pub birth_date: Option<String>,
}

/// Fields to change; absent fields stay as they are.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ProfilePatch {
    pub display_name: Option<String>,
    /// Changing an adult to a child removes the PIN.
    pub kind: Option<ProfileKind>,
    /// `YYYY-MM-DD`; null clears it.
    #[serde(default, deserialize_with = "nullable")]
    #[schema(value_type = Option<String>)]
    pub birth_date: Option<Option<String>>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PinChange {
    /// The new PIN, 4 to 8 digits; null removes the PIN.
    pub pin: Option<String>,
    /// The PIN in force. Required when the profile has one.
    pub current_pin: Option<String>,
}

#[derive(Debug, Deserialize, ToSchema)]
pub struct PinAttempt {
    pub pin: String,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct PinVerdict {
    pub valid: bool,
}

#[derive(FromRow)]
struct ProfileRow {
    id: String,
    display_name: String,
    kind: String,
    birth_date: Option<String>,
    has_pin: bool,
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
            has_pin: self.has_pin,
            created_at: self.created_at,
        })
    }
}

async fn load_profile(db: &SqlitePool, id: &str) -> Result<Profile, ApiError> {
    let row: ProfileRow = sqlx::query_as(
        "SELECT id, display_name, kind, birth_date, pin_hash IS NOT NULL AS has_pin, created_at \
         FROM profile WHERE id = ?1",
    )
    .bind(id)
    .fetch_optional(db)
    .await?
    .ok_or(ApiError::not_found())?;
    row.into_api()
}

fn valid_name(name: &str) -> Result<&str, ApiError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME_CHARS {
        return Err(ApiError::invalid("display_name"));
    }
    Ok(name)
}

fn valid_birth_date(birth_date: Option<&str>) -> Result<(), ApiError> {
    match birth_date {
        Some(date) if PartialDate::new(Some(date), DatePrecision::Day).is_err() => {
            Err(ApiError::invalid("birth_date"))
        }
        _ => Ok(()),
    }
}

pub(crate) async fn is_adult(db: &SqlitePool, profile_id: &str) -> Result<bool, ApiError> {
    let kind: String = sqlx::query_scalar("SELECT kind FROM profile WHERE id = ?1")
        .bind(profile_id)
        .fetch_one(db)
        .await?;
    Ok(kind == ProfileKind::Adult.as_str())
}

/// Passes when the profile has no PIN, or `attempt` is its PIN.
/// Otherwise `403 pin_required` (none given) or `403 pin_incorrect`.
pub(crate) async fn require_pin(
    db: &SqlitePool,
    profile_id: &str,
    attempt: Option<String>,
) -> Result<(), ApiError> {
    let stored: Option<String> = sqlx::query_scalar("SELECT pin_hash FROM profile WHERE id = ?1")
        .bind(profile_id)
        .fetch_one(db)
        .await?;
    let Some(stored) = stored else {
        return Ok(());
    };
    let attempt = attempt.ok_or(forbidden("pin_required"))?;
    if pin::verify(attempt, stored).await? {
        Ok(())
    } else {
        Err(forbidden("pin_incorrect"))
    }
}

#[utoipa::path(
    get,
    path = "/api/profiles",
    responses((status = 200, body = [Profile]), (status = 500, body = ErrorBody))
)]
pub async fn list_profiles(State(state): State<AppState>) -> Result<Json<Vec<Profile>>, ApiError> {
    let rows: Vec<ProfileRow> = sqlx::query_as(
        "SELECT id, display_name, kind, birth_date, pin_hash IS NOT NULL AS has_pin, created_at \
         FROM profile ORDER BY id",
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
    let new = json_body(body)?;
    let display_name = valid_name(&new.display_name)?;
    valid_birth_date(new.birth_date.as_deref())?;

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
    Ok((
        StatusCode::CREATED,
        Json(load_profile(&state.db, &id).await?),
    ))
}

#[utoipa::path(
    patch,
    path = "/api/profiles/{id}",
    request_body = ProfilePatch,
    params(("id" = String, Path, description = "Profile ID")),
    responses(
        (status = 200, body = Profile),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, description = "`last_adult`: one adult profile must remain", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn update_profile(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Result<Json<ProfilePatch>, JsonRejection>,
) -> Result<Json<Profile>, ApiError> {
    let id = parse_id(&id).ok_or(ApiError::not_found())?;
    let patch = json_body(body)?;
    let current = load_profile(&state.db, &id).await?;

    let display_name = match patch.display_name.as_deref() {
        Some(name) => valid_name(name)?.to_owned(),
        None => current.display_name,
    };
    let birth_date = match patch.birth_date {
        Some(birth_date) => {
            valid_birth_date(birth_date.as_deref())?;
            birth_date
        }
        None => current.birth_date,
    };
    let kind = patch.kind.unwrap_or(current.kind);

    let mut tx = state.db.begin().await?;
    if current.kind == ProfileKind::Adult && kind == ProfileKind::Child {
        // Someone must remain who can empty the trash.
        let other_adults: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM profile WHERE kind = 'adult' AND id <> ?1")
                .bind(&id)
                .fetch_one(&mut *tx)
                .await?;
        if other_adults == 0 {
            return Err(conflict("last_adult"));
        }
    }
    sqlx::query(
        "UPDATE profile SET display_name = ?1, kind = ?2, birth_date = ?3, \
         pin_hash = CASE WHEN ?2 = 'adult' THEN pin_hash END, \
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?4",
    )
    .bind(&display_name)
    .bind(kind.as_str())
    .bind(&birth_date)
    .bind(&id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    load_profile(&state.db, &id).await.map(Json)
}

#[utoipa::path(
    put,
    path = "/api/profiles/{id}/pin",
    request_body = PinChange,
    params(("id" = String, Path, description = "Profile ID")),
    responses(
        (status = 200, description = "The profile; `has_pin` tells the outcome", body = Profile),
        (status = 400, body = ErrorBody),
        (status = 403, description = "`pin_required` or `pin_incorrect`: the PIN in force must be given to change or remove it", body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, description = "`adult_required`: only adult profiles have a PIN", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn set_pin(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Result<Json<PinChange>, JsonRejection>,
) -> Result<Json<Profile>, ApiError> {
    let id = parse_id(&id).ok_or(ApiError::not_found())?;
    let change = json_body(body)?;
    let profile = load_profile(&state.db, &id).await?;
    if profile.kind != ProfileKind::Adult {
        return Err(conflict("adult_required"));
    }
    if change.pin.as_deref().is_some_and(|new| !pin::is_valid(new)) {
        return Err(ApiError::invalid("pin"));
    }
    require_pin(&state.db, &id, change.current_pin).await?;

    let pin_hash = match change.pin {
        Some(new) => Some(pin::hash(new).await?),
        None => None,
    };
    sqlx::query(
        "UPDATE profile SET pin_hash = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') \
         WHERE id = ?2",
    )
    .bind(pin_hash)
    .bind(&id)
    .execute(&state.db)
    .await?;
    load_profile(&state.db, &id).await.map(Json)
}

#[utoipa::path(
    post,
    path = "/api/profiles/{id}/verify-pin",
    request_body = PinAttempt,
    params(("id" = String, Path, description = "Profile ID")),
    responses(
        (status = 200, description = "Whether the PIN is right", body = PinVerdict),
        (status = 400, body = ErrorBody),
        (status = 404, body = ErrorBody),
        (status = 409, description = "`pin_not_set`: the profile has no PIN", body = ErrorBody),
        (status = 500, body = ErrorBody)
    )
)]
pub async fn verify_pin(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Result<Json<PinAttempt>, JsonRejection>,
) -> Result<Json<PinVerdict>, ApiError> {
    let id = parse_id(&id).ok_or(ApiError::not_found())?;
    let attempt = json_body(body)?;
    let stored: Option<Option<String>> =
        sqlx::query_scalar("SELECT pin_hash FROM profile WHERE id = ?1")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?;
    let stored = stored
        .ok_or(ApiError::not_found())?
        .ok_or(conflict("pin_not_set"))?;
    let valid = pin::verify(attempt.pin, stored).await?;
    Ok(Json(PinVerdict { valid }))
}
