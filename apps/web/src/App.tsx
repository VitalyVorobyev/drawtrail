import { t } from "./messages";

export function App() {
  return (
    <main className="shell">
      <h1>{t("app.name")}</h1>
      <p className="tagline">{t("app.tagline")}</p>
      <p>{t("skeleton.notice")}</p>
    </main>
  );
}
