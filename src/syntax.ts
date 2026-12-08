import hljs from "highlight.js/lib/core";
import lua from "highlight.js/lib/languages/lua";
import json from "highlight.js/lib/languages/json";

hljs.registerLanguage("lua", lua);
hljs.registerLanguage("json", json);

export function highlighted(source: string, language: "lua" | "json") {
  if (source.length > 256 * 1024) return undefined;
  return hljs.highlight(source, { language, ignoreIllegals: true }).value;
}
