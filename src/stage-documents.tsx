import { useEffect, useState } from "react";
import { Code } from "./code.js";
import { verified, type RetainedDocument } from "./documents.js";
import type { Stage } from "./stages.js";

export function StageDocument({
  doc,
  origin,
  select,
}: {
  doc: RetainedDocument;
  origin?: Stage;
  select: (stage: string) => void;
}) {
  const [valid, setValid] = useState<boolean>();
  useEffect(() => {
    let active = true;
    setValid(undefined);
    verified(doc)
      .then((ok) => {
        if (active) setValid(ok);
      })
      .catch(() => {
        if (active) setValid(false);
      });
    return () => {
      active = false;
    };
  }, [doc]);
  return (
    <details className="stage-document" open>
      <summary>{doc.name}</summary>
      {valid === undefined ? (
        <p>Verifying SHA-256…</p>
      ) : valid ? (
        <>
          <small className="digest">SHA-256 {doc.sha256}</small>
          {origin ? (
            <button type="button" onClick={() => select(origin.id)}>
              {origin.first.type === "workflow.started"
                ? "View run input"
                : "View producer · " + origin.name}
            </button>
          ) : (
            doc.source && <small>Source could not be verified.</small>
          )}
          {doc.name.endsWith(".json") ? (
            <Code source={doc.text} language="json" />
          ) : (
            <pre>{doc.text}</pre>
          )}
        </>
      ) : (
        <p>
          Document content could not be verified against its recorded digest.
        </p>
      )}
    </details>
  );
}
