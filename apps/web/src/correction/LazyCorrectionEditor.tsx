import { Suspense, lazy } from "react";

import { t } from "../messages";
import { QuietFallback } from "../ui/QuietFallback";
import type { CorrectionEditorProps } from "./CorrectionEditor";

// The editor and the image stage it is built on are fetched when it is first opened, not with the wall.
const Editor = lazy(() => import("./CorrectionEditor").then((module) => ({ default: module.CorrectionEditor })));

/** The correction editor, loaded on first use; a quiet spinner stands in meanwhile. */
export function CorrectionEditor(props: CorrectionEditorProps) {
  return (
    <Suspense fallback={<QuietFallback label={t("correction.loading")} />}>
      <Editor {...props} />
    </Suspense>
  );
}
