import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  convertDocxToHtml,
  parseWorkbook,
  type OfficeSheetGrid,
  type OfficeWorkbookGrid,
} from "@/lib/office-preview-content";
import { resolveOfficePreviewKind } from "@/lib/office-preview-format";
import { getOfficePreviewStrings, readOfficePreviewLocale } from "@/lib/office-preview-strings";
import "@/styles/office-preview.css";

const locale = readOfficePreviewLocale();
const strings = getOfficePreviewStrings(locale);
document.documentElement.lang = locale;

type PreviewState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "unsupported" }
  | { status: "spreadsheet"; workbook: OfficeWorkbookGrid }
  | { status: "document"; html: string };

const RESOURCE_BLOB_PATH_PATTERN = /^\/api\/v1\/resources\/[^/]+\/blob$/;

export const resolveOfficePreviewSource = (rawSource: string | null, baseHref: string): string | null => {
  if (!rawSource) return null;
  try {
    const url = new URL(rawSource, baseHref);
    if (url.origin !== new URL(baseHref).origin) return null;
    if (!RESOURCE_BLOB_PATH_PATTERN.test(url.pathname)) return null;
    return `${url.pathname}${url.search}`;
  } catch {
    return null;
  }
};

const SheetTable = ({ sheet }: { sheet: OfficeSheetGrid }) => {
  if (sheet.rows.length === 0 || sheet.columns.length === 0) {
    return <p className="office-preview__empty">{strings.emptySheet}</p>;
  }
  return (
    <>
      {sheet.truncated ? (
        <p className="office-preview__notice" role="status">
          {strings.truncated(sheet.rows.length, sheet.columns.length)}
        </p>
      ) : null}
      <div className="office-preview__sheet-scroll">
        <table className="office-preview__sheet">
          <thead>
            <tr>
              <th className="office-preview__corner" aria-hidden="true" />
              {sheet.columns.map((column) => (
                <th key={column} scope="col" className="office-preview__column">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((cells, rowIndex) => (
              <tr key={rowIndex}>
                <th scope="row" className="office-preview__row-index">
                  {rowIndex + 1}
                </th>
                {cells.map((cell, cellIndex) => (
                  <td
                    key={cellIndex}
                    rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                    colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                    className={cell.numeric ? "office-preview__cell office-preview__cell--numeric" : "office-preview__cell"}
                  >
                    {cell.text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
};

const SpreadsheetView = ({ workbook }: { workbook: OfficeWorkbookGrid }) => {
  const [selected, setSelected] = useState(0);
  const sheet = workbook.sheets[selected] ?? workbook.sheets[0];
  if (!sheet) return <p className="office-preview__empty">{strings.emptySheet}</p>;

  return (
    <div className="office-preview__spreadsheet">
      {workbook.sheets.length > 1 ? (
        <div className="office-preview__tabs" role="tablist" aria-label={strings.sheetsLabel}>
          {workbook.sheets.map((item, index) => (
            <button
              key={`${item.name}-${index}`}
              type="button"
              role="tab"
              aria-selected={index === selected}
              aria-label={strings.sheetLabel(item.name)}
              className={index === selected ? "office-preview__tab office-preview__tab--active" : "office-preview__tab"}
              onClick={() => setSelected(index)}
            >
              {item.name}
            </button>
          ))}
        </div>
      ) : null}
      <SheetTable sheet={sheet} />
    </div>
  );
};

const OfficePreviewPage = () => {
  const params = new URLSearchParams(window.location.search);
  const filename = params.get("name")?.trim() || "document";
  const source = resolveOfficePreviewSource(params.get("src"), window.location.href);
  const kind = resolveOfficePreviewKind(null, filename);
  const [state, setState] = useState<PreviewState>({ status: "loading" });

  useEffect(() => {
    document.title = `${filename} - EdgeEver`;
  }, [filename]);

  useEffect(() => {
    if (!source || !kind) {
      setState({ status: source ? "unsupported" : "error" });
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch(source, {
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = await response.arrayBuffer();
        if (cancelled) return;
        if (kind === "spreadsheet") {
          const workbook = await parseWorkbook(buffer);
          if (!cancelled) setState({ status: "spreadsheet", workbook });
          return;
        }
        const converted = await convertDocxToHtml(buffer);
        if (!cancelled) setState({ status: "document", html: converted.html });
      } catch {
        if (!cancelled && !controller.signal.aborted) setState({ status: "error" });
      }
    };
    setState({ status: "loading" });
    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [kind, source]);

  const downloadLink = source ? (
    <a className="office-preview__action" href={source} download={filename}>
      {strings.download}
    </a>
  ) : null;

  return (
    <div className="office-preview">
      <header className="office-preview__bar">
        <h1 className="office-preview__title">{filename}</h1>
        {downloadLink}
      </header>
      <main className="office-preview__body">
        {state.status === "loading" ? (
          <p className="office-preview__status" role="status">{strings.loading}</p>
        ) : null}
        {state.status === "error" ? (
          <section className="office-preview__message" role="alert">
            <h2>{strings.errorTitle}</h2>
            <p>{strings.errorDescription}</p>
            {downloadLink}
          </section>
        ) : null}
        {state.status === "unsupported" ? (
          <section className="office-preview__message" role="status">
            <p>{strings.unsupported}</p>
            {downloadLink}
          </section>
        ) : null}
        {state.status === "spreadsheet" ? <SpreadsheetView workbook={state.workbook} /> : null}
        {state.status === "document" ? (
          <article className="office-preview__document" dangerouslySetInnerHTML={{ __html: state.html }} />
        ) : null}
      </main>
    </div>
  );
};

const rootElement = document.getElementById("office-preview-root");
if (rootElement) {
  createRoot(rootElement).render(<OfficePreviewPage />);
}
