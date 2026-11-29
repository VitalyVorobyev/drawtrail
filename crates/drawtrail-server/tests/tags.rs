//! End-to-end tests of the tag system: filtering by several tags, grouping the wall, bulk
//! tagging, and renaming, colouring, merging and deleting tags. Libraries live in temporary
//! directories.

mod common;

use axum::http::{Method, StatusCode};
use common::*;
use drawtrail_server::AppState;
use serde_json::{Value, json};
use tempfile::TempDir;

const UNKNOWN_ID: &str = "0190a000-0000-7000-8000-000000000000";

async fn patch(state: &AppState, uri: &str, body: Value) -> Reply {
    call(state, Method::PATCH, uri, None, Some(body)).await
}

async fn put(state: &AppState, uri: &str, body: Value) -> Reply {
    call(state, Method::PUT, uri, None, Some(body)).await
}

async fn post(state: &AppState, uri: &str, body: Value) -> Reply {
    call(state, Method::POST, uri, None, Some(body)).await
}

async fn delete(state: &AppState, uri: &str) -> Reply {
    call(state, Method::DELETE, uri, None, None).await
}

async fn detail(state: &AppState, artwork_id: &str) -> Value {
    get(state, &format!("/api/artworks/{artwork_id}"))
        .await
        .expect(StatusCode::OK)
}

/// IDs of the artworks a list request returns, in order.
async fn listed(state: &AppState, uri: &str) -> Vec<String> {
    let list = get(state, uri).await.expect(StatusCode::OK);
    list["items"].as_array().unwrap().iter().map(id).collect()
}

fn invalid(reply: &Reply, field: &str) {
    assert_eq!(
        reply.expect(StatusCode::BAD_REQUEST),
        json!({ "code": "invalid_request", "field": field })
    );
}

fn labels(artwork: &Value) -> Vec<String> {
    artwork["tags"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tag| tag["label"].as_str().unwrap().to_owned())
        .collect()
}

/// (group label or "-", artwork ID) of every row a grouped list returns, following the
/// cursor through pages of `limit`.
async fn grouped(state: &AppState, query: &str, limit: usize) -> Vec<(String, String)> {
    let mut rows = Vec::new();
    let mut cursor = String::new();
    loop {
        let uri = format!("/api/artworks?group=tag&limit={limit}{query}{cursor}");
        let page = get(state, &uri).await.expect(StatusCode::OK);
        let items = page["items"].as_array().unwrap();
        assert!(items.len() <= limit);
        for item in items {
            let group = item["group_tag"]["label"]
                .as_str()
                .unwrap_or("-")
                .to_owned();
            rows.push((group, id(item)));
        }
        match page["next_cursor"].as_str() {
            Some(next) => {
                // Percent-encoded as a browser would: the tag key in it may hold anything.
                let encoded: String = next.bytes().map(|byte| format!("%{byte:02X}")).collect();
                cursor = format!("&cursor={encoded}");
            }
            None => return rows,
        }
    }
}

async fn bulk(state: &AppState, profile: Option<&str>, body: Value) -> Reply {
    call(state, Method::POST, "/api/tags/bulk", profile, Some(body)).await
}

fn tag_named<'a>(tags: &'a Value, label: &str) -> &'a Value {
    tags.as_array()
        .unwrap()
        .iter()
        .find(|tag| tag["label"] == label)
        .unwrap_or_else(|| panic!("no tag {label}"))
}

#[tokio::test]
async fn several_tags_narrow_the_wall_together_and_page_with_every_sort() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let mut ids = Vec::new();
    for n in 0..7u32 {
        ids.push(id(&upload(&state, &png(10 + n, 10)).await));
    }
    // 0..=4 carry "a", 2..=6 carry "b"; 5 and 6 also "c". 2, 3 and 4 carry both "a" and "b".
    for (range, label) in [(0..5, "a"), (2..7, "B"), (5..7, "c")] {
        bulk(
            &state,
            None,
            json!({ "artwork_ids": ids[range], "add": [label] }),
        )
        .await
        .expect(StatusCode::OK);
    }
    let both: Vec<String> = vec![ids[4].clone(), ids[3].clone(), ids[2].clone()];

    assert_eq!(listed(&state, "/api/artworks?tag=a&tag=b").await, both);
    // Case, order and repeats do not matter; an empty value filters nothing.
    assert_eq!(
        listed(&state, "/api/artworks?tag=B&tag=A&tag=b&tag=").await,
        both
    );
    assert!(listed(&state, "/api/artworks?tag=a&tag=c").await.is_empty());
    assert!(
        listed(&state, "/api/artworks?tag=a&tag=nothing")
            .await
            .is_empty()
    );

    // Paging through the pair, one work at a time, in both sort orders.
    for sort in ["imported", "created"] {
        let mut seen = Vec::new();
        let mut cursor = String::new();
        loop {
            let uri = format!("/api/artworks?tag=a&tag=b&sort={sort}&limit=1{cursor}");
            let page = get(&state, &uri).await.expect(StatusCode::OK);
            seen.extend(page["items"].as_array().unwrap().iter().map(id));
            match page["next_cursor"].as_str() {
                Some(next) => cursor = format!("&cursor={next}"),
                None => break,
            }
        }
        assert_eq!(seen, both, "{sort}");
    }

    // With the other filters.
    let adult = default_profile(&state).await;
    put(
        &state,
        &format!("/api/artworks/{}/favorite", ids[3]),
        json!(null),
    )
    .await
    .expect(StatusCode::NO_CONTENT);
    assert_eq!(
        listed(
            &state,
            &format!("/api/artworks?tag=a&tag=b&favorite=true&artist={adult}")
        )
        .await,
        std::slice::from_ref(&ids[3])
    );

    // Untagged: only works without any tag; a work in the trash is in neither list.
    let plain = id(&upload(&state, &png(40, 10)).await);
    let gone = id(&upload(&state, &png(41, 10)).await);
    delete(&state, &format!("/api/artworks/{gone}"))
        .await
        .expect(StatusCode::OK);
    assert_eq!(
        listed(&state, "/api/artworks?untagged=true").await,
        std::slice::from_ref(&plain)
    );
    assert_eq!(
        listed(&state, "/api/artworks?untagged=false").await.len(),
        8
    );
    assert!(
        listed(&state, "/api/artworks?untagged=true&tag=a")
            .await
            .is_empty()
    );
    invalid(
        &get(&state, "/api/artworks?untagged=perhaps").await,
        "query",
    );
    let many: String = (0..21).map(|n| format!("&tag=t{n}")).collect();
    invalid(&get(&state, &format!("/api/artworks?{many}")).await, "tag");
}

#[tokio::test]
async fn the_wall_groups_by_tag_with_every_work_under_each_of_its_tags() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let mut ids = Vec::new();
    for n in 0..5u32 {
        ids.push(id(&upload(&state, &png(10 + n, 10)).await));
    }
    // A label with the cursor's own separator and other awkward characters.
    const AWKWARD: &str = "b~1 & é";
    bulk(
        &state,
        None,
        json!({ "artwork_ids": ids[0..3], "add": [AWKWARD] }),
    )
    .await
    .expect(StatusCode::OK);
    bulk(
        &state,
        None,
        json!({ "artwork_ids": ids[1..4], "add": ["Apple"] }),
    )
    .await
    .expect(StatusCode::OK);
    // ids[4] has no tag.
    let row = |group: &str, index: usize| (group.to_owned(), ids[index].clone());
    let expected = vec![
        row("Apple", 3),
        row("Apple", 2),
        row("Apple", 1),
        row(AWKWARD, 2),
        row(AWKWARD, 1),
        row(AWKWARD, 0),
        row("-", 4),
    ];
    for limit in [1, 2, 3, 200] {
        assert_eq!(grouped(&state, "", limit).await, expected, "limit {limit}");
    }
    let first = get(&state, "/api/artworks?group=tag&limit=1").await.json();
    assert_eq!(first["items"][0]["group_tag"]["color"], Value::Null);
    // A list that is not grouped names no group.
    let plain = get(&state, "/api/artworks").await.json();
    assert_eq!(plain["items"][0]["group_tag"], Value::Null);
    assert_eq!(plain["items"][0]["tag_ids"], json!([]));
    assert_eq!(plain["items"][1]["tag_ids"].as_array().unwrap().len(), 1);
    assert_eq!(plain["items"][2]["tag_ids"].as_array().unwrap().len(), 2);

    // By date made inside each group: dated works first, unknown dates last.
    patch(
        &state,
        &format!("/api/artworks/{}", ids[1]),
        json!({ "created_date": { "value": "2024", "precision": "year" } }),
    )
    .await
    .expect(StatusCode::OK);
    patch(
        &state,
        &format!("/api/artworks/{}", ids[0]),
        json!({ "created_date": { "value": "2025-03-01", "precision": "day" } }),
    )
    .await
    .expect(StatusCode::OK);
    let by_date = vec![
        row("Apple", 1),
        row("Apple", 3),
        row("Apple", 2),
        row(AWKWARD, 0),
        row(AWKWARD, 1),
        row(AWKWARD, 2),
        row("-", 4),
    ];
    for limit in [1, 2, 200] {
        assert_eq!(
            grouped(&state, "&sort=created", limit).await,
            by_date,
            "limit {limit}"
        );
    }

    // Filters apply before grouping: works with "apple", under each of their tags.
    assert_eq!(
        grouped(&state, "&tag=apple", 2).await,
        vec![
            row("Apple", 3),
            row("Apple", 2),
            row("Apple", 1),
            row(AWKWARD, 2),
            row(AWKWARD, 1),
        ]
    );
    assert_eq!(
        grouped(&state, "&untagged=true", 2).await,
        vec![row("-", 4)]
    );
    invalid(&get(&state, "/api/artworks?group=artist").await, "query");
    invalid(
        &get(&state, "/api/artworks?group=tag&cursor=nonsense~apple").await,
        "cursor",
    );
}

#[tokio::test]
async fn tags_are_put_on_and_taken_off_many_works_at_once() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let adult = default_profile(&state).await;
    let child = add_profile(&state, "Artist", "child").await;
    let one = id(&upload(&state, &png(10, 10)).await);
    let two = id(&upload(&state, &png(11, 10)).await);
    let trashed = id(&upload(&state, &png(12, 10)).await);
    put(
        &state,
        &format!("/api/artworks/{one}/tags"),
        json!({ "labels": ["Comics", "old"] }),
    )
    .await
    .expect(StatusCode::OK);
    put(
        &state,
        &format!("/api/artworks/{trashed}/tags"),
        json!({ "labels": ["old"] }),
    )
    .await
    .expect(StatusCode::OK);
    delete(&state, &format!("/api/artworks/{trashed}"))
        .await
        .expect(StatusCode::OK);
    let before = detail(&state, &one).await;

    let result = bulk(
        &state,
        Some(&child),
        json!({
            "artwork_ids": [one, two, trashed, UNKNOWN_ID, one],
            "add": [" COMICS ", "School", "school", "Sea \u{a0}  monster", " sea monster"],
            "remove": ["Old", "never used"],
        }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(
        result,
        json!({ "tagged": [one, two], "skipped_trashed": [trashed], "not_found": [UNKNOWN_ID] })
    );

    let after = detail(&state, &one).await;
    assert_eq!(labels(&after), ["Comics", "School", "Sea monster"]);
    // The link that was there keeps who made it; the new ones name who acted.
    assert_eq!(after["tags"][0]["source_profile_id"], adult.as_str());
    assert_eq!(
        after["tags"][0]["created_at"],
        before["tags"][0]["created_at"]
    );
    assert_eq!(after["tags"][1]["source"], "profile");
    assert_eq!(after["tags"][1]["source_profile_id"], child.as_str());
    assert_eq!(after["tags"][1]["confirmed"], true);
    assert_eq!(after["updated_by"], child.as_str());
    assert_eq!(
        labels(&detail(&state, &two).await),
        ["Comics", "School", "Sea monster"]
    );
    // The work in the trash is as it was.
    assert_eq!(labels(&detail(&state, &trashed).await), ["old"]);

    let tags = get(&state, "/api/tags").await.json();
    assert_eq!(tag_named(&tags, "Comics")["artwork_count"], 2);
    assert_eq!(tag_named(&tags, "School")["artwork_count"], 2);
    assert_eq!(tag_named(&tags, "old")["artwork_count"], 0);
    assert_eq!(tags.as_array().unwrap().len(), 4);

    // Requests that make no sense change nothing.
    for (body, field) in [
        (json!({ "artwork_ids": [], "add": ["x"] }), "artwork_ids"),
        (
            json!({ "artwork_ids": ["nope"], "add": ["x"] }),
            "artwork_ids",
        ),
        (
            json!({ "artwork_ids": vec![UNKNOWN_ID; 1001], "add": ["x"] }),
            "artwork_ids",
        ),
        (json!({ "artwork_ids": [one] }), "add"),
        (json!({ "artwork_ids": [one], "add": ["  "] }), "add"),
        (
            json!({ "artwork_ids": [one], "add": ["x".repeat(51)] }),
            "add",
        ),
        (
            json!({ "artwork_ids": [one], "add": ["x"], "remove": ["X"] }),
            "remove",
        ),
        (
            json!({ "artwork_ids": [one], "add": (0..21).map(|n| format!("t{n}")).collect::<Vec<_>>() }),
            "add",
        ),
    ] {
        invalid(&bulk(&state, None, body).await, field);
    }
    // All or nothing: one work over the limit of 50 undoes the whole request, new tags too.
    put(
        &state,
        &format!("/api/artworks/{two}/tags"),
        json!({ "labels": (0..45).map(|n| format!("n{n}")).collect::<Vec<_>>() }),
    )
    .await
    .expect(StatusCode::OK);
    bulk(
        &state,
        None,
        json!({ "artwork_ids": [one, two], "add": (0..6).map(|n| format!("extra {n}")).collect::<Vec<_>>() }),
    )
    .await
    .expect_error(StatusCode::CONFLICT, "too_many_tags");
    assert_eq!(
        labels(&detail(&state, &one).await),
        ["Comics", "School", "Sea monster"]
    );
    let tags = get(&state, "/api/tags").await.json();
    assert!(
        tags.as_array()
            .unwrap()
            .iter()
            .all(|tag| !tag["label"].as_str().unwrap().starts_with("extra"))
    );
}

#[tokio::test]
async fn tags_are_renamed_coloured_given_a_cover_merged_and_deleted() {
    let dir = TempDir::new().unwrap();
    let state = open(&dir).await;
    let adult = default_profile(&state).await;
    let child = add_profile(&state, "Artist", "child").await;
    let older = id(&upload(&state, &png(30, 20)).await);
    let newer = id(&upload(&state, &png(20, 40)).await);
    let other = id(&upload(&state, &png(25, 25)).await);
    bulk(
        &state,
        Some(&child),
        json!({ "artwork_ids": [older, newer], "add": ["Dragon"] }),
    )
    .await
    .expect(StatusCode::OK);
    bulk(
        &state,
        None,
        json!({ "artwork_ids": [newer, other], "add": ["drakon"] }),
    )
    .await
    .expect(StatusCode::OK);
    bulk(
        &state,
        None,
        json!({ "artwork_ids": [other], "add": ["School"] }),
    )
    .await
    .expect(StatusCode::OK);
    let tags = get(&state, "/api/tags").await.expect(StatusCode::OK);
    let dragon = id(tag_named(&tags, "Dragon"));
    let drakon = id(tag_named(&tags, "drakon"));
    let school = id(tag_named(&tags, "School"));
    let tag = |tag_id: &str| format!("/api/tags/{tag_id}");

    // Without a chosen cover the most recently added work stands in, with its size.
    let listed_dragon = tag_named(&tags, "Dragon");
    assert_eq!(listed_dragon["color"], Value::Null);
    assert_eq!(listed_dragon["cover_artwork_id"], Value::Null);
    assert_eq!(listed_dragon["cover"]["artwork_id"], newer.as_str());
    assert_eq!(listed_dragon["cover"]["width"], 20);
    assert_eq!(listed_dragon["cover"]["height"], 40);
    assert!(listed_dragon["last_tagged_at"].is_string());
    get(
        &state,
        listed_dragon["cover"]["thumbnail_url"].as_str().unwrap(),
    )
    .await
    .expect(StatusCode::OK);

    // Colour and cover.
    let changed = patch(
        &state,
        &tag(&dragon),
        json!({ "color": "teal", "cover_artwork_id": older }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(changed["color"], "teal");
    assert_eq!(changed["cover_artwork_id"], older.as_str());
    assert_eq!(changed["cover"]["artwork_id"], older.as_str());
    assert_eq!(changed["cover"]["width"], 30);
    assert_eq!(changed["label"], "Dragon");
    assert_eq!(changed["artwork_count"], 2);
    assert_eq!(detail(&state, &older).await["tags"][0]["color"], "teal");
    let wall = get(&state, "/api/artworks?group=tag&tag=dragon&limit=1")
        .await
        .json();
    assert_eq!(wall["items"][0]["group_tag"]["color"], "teal");
    // Only a palette key is a colour; only a live work with the tag is a cover.
    invalid(
        &patch(&state, &tag(&dragon), json!({ "color": "#ff0000" })).await,
        "body",
    );
    for cover in [json!(other), json!(UNKNOWN_ID), json!("nope")] {
        invalid(
            &patch(&state, &tag(&dragon), json!({ "cover_artwork_id": cover })).await,
            "cover_artwork_id",
        );
    }
    // A chosen cover in the trash steps aside, and is back with the work.
    delete(&state, &format!("/api/artworks/{older}"))
        .await
        .expect(StatusCode::OK);
    let tags = get(&state, "/api/tags").await.json();
    assert_eq!(
        tag_named(&tags, "Dragon")["cover"]["artwork_id"],
        newer.as_str()
    );
    assert_eq!(tag_named(&tags, "Dragon")["artwork_count"], 1);
    post(
        &state,
        &format!("/api/artworks/{older}/restore"),
        json!(null),
    )
    .await
    .expect(StatusCode::OK);
    // Clearing both.
    let cleared = patch(
        &state,
        &tag(&drakon),
        json!({ "color": "pink", "cover_artwork_id": null }),
    )
    .await
    .expect(StatusCode::OK);
    assert_eq!(cleared["color"], "pink");
    let cleared = patch(&state, &tag(&drakon), json!({ "color": null }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(cleared["color"], Value::Null);

    // Renaming: trimmed, unique whatever the case, and its own label in another case is fine.
    patch(&state, &tag(&dragon), json!({ "label": " DRAKON " }))
        .await
        .expect_error(StatusCode::CONFLICT, "tag_exists");
    patch(&state, &tag(&dragon), json!({ "label": "ÉCOLE" }))
        .await
        .expect(StatusCode::OK);
    patch(&state, &tag(&school), json!({ "label": "école" }))
        .await
        .expect_error(StatusCode::CONFLICT, "tag_exists");
    let renamed = patch(&state, &tag(&dragon), json!({ "label": "  dragon " }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(renamed["label"], "dragon");
    assert_eq!(renamed["color"], "teal");
    for bad in [json!("   "), json!("x".repeat(51))] {
        invalid(
            &patch(&state, &tag(&dragon), json!({ "label": bad })).await,
            "label",
        );
    }
    assert_eq!(
        listed(&state, "/api/artworks?tag=Dragon").await,
        [newer.clone(), older.clone()]
    );
    patch(&state, &tag(UNKNOWN_ID), json!({ "label": "x" }))
        .await
        .expect_error(StatusCode::NOT_FOUND, "not_found");

    // Merging "drakon" into "dragon": the works of both, once each; nothing else changes.
    let before = detail(&state, &newer).await;
    let merge = |tag_id: &str| format!("/api/tags/{tag_id}/merge");
    for into in [json!(drakon), json!(UNKNOWN_ID), json!("nope")] {
        invalid(
            &post(&state, &merge(&drakon), json!({ "into": into })).await,
            "into",
        );
    }
    let merged = post(&state, &merge(&drakon), json!({ "into": dragon }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(merged["id"], dragon.as_str());
    assert_eq!(merged["label"], "dragon");
    assert_eq!(merged["artwork_count"], 3);
    assert_eq!(merged["color"], "teal");
    assert_eq!(merged["cover_artwork_id"], older.as_str());
    assert_eq!(
        listed(&state, "/api/artworks?tag=dragon").await,
        [other.clone(), newer.clone(), older.clone()]
    );
    assert!(listed(&state, "/api/artworks?tag=drakon").await.is_empty());
    let after = detail(&state, &newer).await;
    assert_eq!(after["tags"].as_array().unwrap().len(), 1);
    // A work that carried both keeps its link to the tag that stays.
    assert_eq!(after["tags"][0]["source_profile_id"], child.as_str());
    assert_eq!(
        after["tags"][0]["created_at"],
        before["tags"][0]["created_at"]
    );
    // A work that carried only the merged tag keeps who tagged it.
    let moved = detail(&state, &other).await;
    assert_eq!(labels(&moved), ["dragon", "School"]);
    assert_eq!(moved["tags"][0]["source_profile_id"], adult.as_str());
    post(&state, &merge(&drakon), json!({ "into": dragon }))
        .await
        .expect_error(StatusCode::NOT_FOUND, "not_found");
    // A tag without colour or cover takes them from the one merged into it.
    let merged = post(&state, &merge(&dragon), json!({ "into": school }))
        .await
        .expect(StatusCode::OK);
    assert_eq!(merged["label"], "School");
    assert_eq!(merged["color"], "teal");
    assert_eq!(merged["cover_artwork_id"], older.as_str());
    assert_eq!(merged["artwork_count"], 3);

    // Deleting a tag takes it off every work and deletes no work.
    delete(&state, &tag(&school))
        .await
        .expect(StatusCode::NO_CONTENT);
    assert_eq!(get(&state, "/api/tags").await.json(), json!([]));
    assert_eq!(listed(&state, "/api/artworks").await.len(), 3);
    assert_eq!(detail(&state, &other).await["tags"], json!([]));
    assert_eq!(listed(&state, "/api/artworks?untagged=true").await.len(), 3);
    delete(&state, &tag(&school))
        .await
        .expect_error(StatusCode::NOT_FOUND, "not_found");

    // A chosen cover does not keep a work from leaving the trash for good.
    bulk(
        &state,
        None,
        json!({ "artwork_ids": [older], "add": ["kept"] }),
    )
    .await
    .expect(StatusCode::OK);
    let tags = get(&state, "/api/tags").await.json();
    let kept = id(tag_named(&tags, "kept"));
    patch(&state, &tag(&kept), json!({ "cover_artwork_id": older }))
        .await
        .expect(StatusCode::OK);
    delete(&state, &format!("/api/artworks/{older}"))
        .await
        .expect(StatusCode::OK);
    post(&state, "/api/trash/empty", json!({}))
        .await
        .expect(StatusCode::OK);
    let tags = get(&state, "/api/tags").await.json();
    assert_eq!(tag_named(&tags, "kept")["cover_artwork_id"], Value::Null);
    assert_eq!(tag_named(&tags, "kept")["artwork_count"], 0);
}
