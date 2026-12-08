import { highlighted } from "./syntax.js";
export function Code({
  source,
  language,
}: {
  source: string;
  language: "lua" | "json";
}) {
  const markup = highlighted(source, language);
  if (markup === undefined)
    return (
      <pre className="source-code">
        <code>{source}</code>
      </pre>
    );
  return (
    <pre className="source-code">
      <code
        className={"language-" + language}
        dangerouslySetInnerHTML={{ __html: markup }}
      />
    </pre>
  );
}
