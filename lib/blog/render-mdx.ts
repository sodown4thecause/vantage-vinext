import * as React from "react";
import * as ReactDOM from "react-dom";
import * as _jsx_runtime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Build-time only (called from content-collections.ts, which runs in Node).
 * Mirrors @content-collections/mdx's react-server renderer, but returns a
 * static HTML string instead of a component: evaluating MDX with
 * `new Function` is fine in the Node content build and forbidden in workerd,
 * so no MDX code string ever reaches the Worker.
 */
export function renderMdxCodeToHtml(code: string): string {
  const scope = { React, ReactDOM, _jsx_runtime };
  const evaluate = new Function(...Object.keys(scope), code);
  const exports = evaluate(...Object.values(scope)) as {
    default: React.ComponentType;
  };
  return renderToStaticMarkup(React.createElement(exports.default));
}
