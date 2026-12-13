import { t } from "../messages";
import { QuietFallback } from "../ui/QuietFallback";

/** The dark room alone, while the viewer's code arrives. */
export function ViewerFallback() {
  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-stage">
      <QuietFallback label={t("viewer.loading")} />
    </div>
  );
}
