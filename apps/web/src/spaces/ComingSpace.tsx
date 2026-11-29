import { t } from "../messages";
import { EmptyState } from "../ui/EmptyState";
import { ExhibitionsArt, WorldsArt } from "./art";

/** Worlds: the lore book. Not built yet (M2); the page says what will live here. */
export function WorldsPage() {
  return <EmptyState art={<WorldsArt />} title={t("worlds.empty.title")} body={t("worlds.empty.body")} note={t("space.soon")} />;
}

/** Exhibitions: shows he curates. Not built yet (M3). */
export function ExhibitionsPage() {
  return (
    <EmptyState art={<ExhibitionsArt />} title={t("exhibitions.empty.title")} body={t("exhibitions.empty.body")} note={t("space.soon")} />
  );
}
