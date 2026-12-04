/** Deterministic inspection of the official UPR workbook before any remote write. */

import type ExcelJS from "exceljs";
import JSZip from "jszip";
import { SaxesParser } from "saxes";
import { posix } from "node:path";
import ExcelJSBare from "exceljs/lib/exceljs.bare.js";
import { EditorClientError } from "./types.js";

const MAX_WORKBOOK_BYTES = 200 * 1024 * 1024;
const BASIC_INFO_SHEETS = new Set(["基本信息", "Basic information", "Basic Information"]);

const NAME_FIELDS: readonly (readonly string[])[] = [
  ["数据集名称", "Process name", "产品", "Product"],
  ["技术路线/工艺路径", "Technology route"],
  ["材质/成分", "Material/Composition"],
  ["形状/状态", "Shape/State"],
  ["规格型号（定量）", "Specifications and models (Quantitative)"],
  ["用途", "Application"],
  ["燃料类型", "Fuel type"],
  ["产品品质（定性）", "Product quality (Qualitative)"],
  ["标准", "Standard"],
  ["来源", "Source"],
  ["补充说明", "Additional notes"],
];

const REFERENCE_PRODUCT_FIELDS = new Set(["参考产品", "Reference product"]);
const ITEM_NAME_FIELDS = new Set(["数据项名称", "Data item name", "Material name"]);
const ITEM_CATEGORY_FIELDS = new Set(["数据项分类", "Data item classification", "Exchange type"]);
const UNIT_FIELDS = new Set(["单位名称", "Unit name", "Unit"]);
const PRODUCT_VALUES = new Set(["产品", "Product"]);

const CATEGORIES = new Map<string, string>([
  ["能源及能源介质（热电）", "input"], ["Energy and energy carriers (heat and electricity)", "input"],
  ["原材料和燃料", "input"], ["Raw materials and fuels", "input"], ["辅助材料", "input"], ["Auxiliary materials", "input"],
  ["自然资源（基本流输入）", "input"], ["Natural resources (elementary flow input)", "input"], ["服务", "input"], ["Services", "input"],
  ["产品", "product"], ["Product", "product"], ["副产品", "product"], ["By-product", "product"],
  ["废弃物（不可回收）", "output"], ["Waste (non-recyclable)", "output"], ["废弃物（可回收）", "output"], ["Waste (recyclable)", "output"],
  ["大气排放", "output"], ["Air emissions", "output"], ["水体排放", "output"], ["Water emissions", "output"], ["土壤排放", "output"], ["Soil emissions", "output"],
]);
const SERVER_FIELDS = new Set(["数据项名称", "Material name", "数据项分类", "Exchange type", "数值", "Value", "单位组名称", "Unit Group", "单位名称", "Unit", "描述", "Exchange description", "产量", "Yield", "流名称", "Flow Name", "化学式", "Formula", "变量名称", "Variable", "基础不确定性", "Basic Uncertainty", "中间流分类", "Middle Type", "来源名称", "Source", "基本流ID", "Elementary flow ID", "背景数据唯一ID", "Background data unique ID", "活动数据质量", "Activity data quality", "背景数据质量", "Background data quality"]);

export interface UprWorkbookIdentity {
  processName: string;
  referenceProduct: string;
  referenceUnit: string;
  dataItemNames: string[];
}

export interface UprWorkbookPreflight extends UprWorkbookIdentity {
  rows: { sheet: string; row: number; name: string; value: string | null; unit: string; category: string; group: string }[];
  warnings: string[];
}

function cellText(cell: ExcelJS.Cell): string {
  return cell.result === 0 ? "0" : cell.text.trim();
}

function clean(value: string, label: string, max = 240): string {
  const text = value.trim();
  if (!text || text.length > max || /[\r\n\0]/u.test(text)) {
    throw new EditorClientError("validation", `${label} must be a non-empty single-line value.`);
  }
  return text;
}

function firstValue(values: ReadonlyMap<string, string>, labels: readonly string[]): string {
  for (const label of labels) {
    const value = values.get(label)?.trim();
    if (value) return value;
  }
  return "";
}

async function rawNumericValues(bytes: Uint8Array): Promise<Map<string, Map<string, string>>> {
  const zip = await JSZip.loadAsync(bytes);
  const relationships = new Map<string, string>();
  const relationParser = new SaxesParser();
  relationParser.on("opentag", (tag) => {
    if (tag.name === "Relationship") relationships.set(String(tag.attributes.Id), String(tag.attributes.Target));
  });
  relationParser.write(await zip.file("xl/_rels/workbook.xml.rels")!.async("string")).close();
  const sheets = new Map<string, string>();
  const workbookParser = new SaxesParser();
  workbookParser.on("opentag", (tag) => {
    if (tag.name === "sheet") sheets.set(String(tag.attributes.name), relationships.get(String(tag.attributes["r:id"]))!);
  });
  workbookParser.write(await zip.file("xl/workbook.xml")!.async("string")).close();
  const result = new Map<string, Map<string, string>>();
  for (const [name, target] of sheets) {
    if (!name.toUpperCase().startsWith("P-")) continue;
    const values = new Map<string, string>();
    let address = "";
    let numeric = false;
    let inValue = false;
    let value = "";
    const parser = new SaxesParser();
    parser.on("opentag", (tag) => {
      if (tag.name === "c") {
        address = String(tag.attributes.r);
        numeric = tag.attributes.t === undefined || tag.attributes.t === "n";
      } else if (tag.name === "v" && numeric) {
        inValue = true;
        value = "";
      }
    });
    parser.on("text", (text) => { if (inValue) value += text; });
    parser.on("closetag", (tag) => {
      if (tag.name === "v" && inValue) { values.set(address, value); inValue = false; }
    });
    const path = posix.resolve("/xl", target).slice(1);
    parser.write(await zip.file(path)!.async("string")).close();
    result.set(name, values);
  }
  return result;
}

export function inspectUprWorkbook(bytes: Uint8Array): Promise<UprWorkbookIdentity>;
export function inspectUprWorkbook(bytes: Uint8Array, preflight: true): Promise<UprWorkbookPreflight>;
export async function inspectUprWorkbook(bytes: Uint8Array, preflight = false): Promise<UprWorkbookIdentity | UprWorkbookPreflight> {
  if (bytes.byteLength < 100 || bytes.byteLength > MAX_WORKBOOK_BYTES) {
    throw new EditorClientError(
      "validation",
      `UPR workbook must be between 100 bytes and ${MAX_WORKBOOK_BYTES} bytes.`,
    );
  }
  const workbook = new ExcelJSBare.Workbook();
  try {
    await workbook.xlsx.load(Uint8Array.from(bytes).buffer);
  } catch (error) {
    throw new EditorClientError(
      "validation",
      `Could not parse UPR workbook: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const basic = workbook.worksheets.find((sheet) => BASIC_INFO_SHEETS.has(sheet.name));
  if (!basic) throw new EditorClientError("validation", "UPR workbook is missing the basic-information sheet.");

  const values = new Map<string, string>();
  basic.eachRow((row, rowNumber) => {
    // Dataset's analysisBasicInformation skips the template's first header row.
    if (rowNumber === 1) return;
    const label = cellText(row.getCell(1));
    if (label) values.set(label, cellText(row.getCell(2)));
  });
  const processParts = NAME_FIELDS.map((labels) => firstValue(values, labels)).filter(Boolean);
  const processName = clean(processParts.join(","), "UPR process name");
  const referenceLabel = [...REFERENCE_PRODUCT_FIELDS].find((label) => values.get(label)?.trim());
  const referenceProduct = clean(referenceLabel ? values.get(referenceLabel) ?? "" : "", "UPR reference product", 80);

  const numericValues = preflight ? await rawNumericValues(bytes) : new Map<string, Map<string, string>>();
  const units = new Set<string>();
  const dataItemNames = new Set<string>();
  const rows: UprWorkbookPreflight["rows"] = [];
  const warnings: string[] = [];
  for (const sheet of workbook.worksheets.filter((item) => item.name.toUpperCase().startsWith("P-"))) {
    if (preflight) {
      const columns = new Map<string, number>();
      const mapped: number[] = [];
      const aliases = new Map([["数值", "Value"], ["Value", "Value"], ["数据项分类", "Exchange type"], ["Exchange type", "Exchange type"], ["数据项名称", "Material name"], ["Material name", "Material name"], ["单位名称", "Unit"], ["Unit", "Unit"]]);
      const seen = new Set<string>();
      sheet.getRow(1).eachCell((cell, column) => {
        const name = cellText(cell).replace(/\u00a0/g, " ");
        const field = aliases.get(name);
        if (field && seen.has(field)) throw new EditorClientError("validation", `${sheet.name} row 1: duplicate column for ${field}.`);
        if (field) seen.add(field);
        if (SERVER_FIELDS.has(name)) { columns.set(name, column); mapped.push(column); }
        else if (name) warnings.push(`${sheet.name} row 1: '${name}' is not read by the server. Use 数值 / Value and 数据项分类 / Exchange type.`);
      });
      const valueColumn = columns.get("数值") ?? columns.get("Value");
      const categoryColumn = columns.get("数据项分类") ?? columns.get("Exchange type");
      if (!valueColumn) throw new EditorClientError("validation", `${sheet.name} row 1: missing 数值 / Value column.`);
      if (!categoryColumn) throw new EditorClientError("validation", `${sheet.name} row 1: missing 数据项分类 / Exchange type column.`);
      const nameColumn = columns.get("数据项名称") ?? columns.get("Material name");
      const unitColumn = columns.get("单位名称") ?? columns.get("Unit");
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1 || !mapped.some((column) => cellText(row.getCell(column)))) return;
        const valueCell = row.getCell(valueColumn);
        const value = numericValues.get(sheet.name)!.get(valueCell.address) ?? cellText(valueCell);
        const category = cellText(row.getCell(categoryColumn));
        const group = CATEGORIES.get(category);
        if (!group) throw new EditorClientError("validation", `${sheet.name} row ${rowNumber}: 数据项分类 / Exchange type '${category}' is not an official category.`);
        const decimal = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(value);
        if (value && (!decimal || BigInt(decimal[5] || "0") > 2147483647n || BigInt(decimal[5] || "0") < -2147483648n || BigInt((decimal[3] ?? decimal[4] ?? "").length) - BigInt(decimal[5] || "0") > 2147483647n || BigInt((decimal[3] ?? decimal[4] ?? "").length) - BigInt(decimal[5] || "0") < -2147483648n)) throw new EditorClientError("validation", `${sheet.name} row ${rowNumber}: 数值 / Value '${value}' is not a valid decimal.`);
        if (!value) warnings.push(`${sheet.name} row ${rowNumber}: 数值 / Value is empty; the server leaves it unset.`);
        rows.push({ sheet: sheet.name, row: rowNumber, name: nameColumn ? cellText(row.getCell(nameColumn)) : "", value: value || null, unit: unitColumn ? cellText(row.getCell(unitColumn)) : "", category, group });
      });
    }
    let headerRow = 0;
    let nameColumn = 0;
    let categoryColumn = 0;
    let unitColumn = 0;
    sheet.eachRow((row, rowNumber) => {
      if (headerRow) return;
      row.eachCell((cell, columnNumber) => {
        const value = cellText(cell);
        if (ITEM_NAME_FIELDS.has(value)) nameColumn = columnNumber;
        if (ITEM_CATEGORY_FIELDS.has(value)) categoryColumn = columnNumber;
        if (UNIT_FIELDS.has(value)) unitColumn = columnNumber;
      });
      if (nameColumn && categoryColumn && unitColumn) headerRow = rowNumber;
    });
    if (!headerRow) continue;
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber <= headerRow) return;
      const itemName = cellText(row.getCell(nameColumn));
      if (itemName) dataItemNames.add(clean(itemName, "UPR data-item name", 255));
      if (!PRODUCT_VALUES.has(cellText(row.getCell(categoryColumn)))) return;
      if (itemName !== referenceProduct) return;
      units.add(clean(cellText(row.getCell(unitColumn)), "UPR reference-product unit", 100));
    });
  }
  if (units.size !== 1) {
    throw new EditorClientError(
      "validation",
      units.size === 0
        ? `No product row matches reference product '${referenceProduct}'.`
        : `Reference product '${referenceProduct}' has multiple units: ${[...units].join(", ")}.`,
    );
  }
  if (dataItemNames.size === 0) {
    throw new EditorClientError("validation", "UPR workbook does not contain any process data items.");
  }
  return {
    processName,
    referenceProduct,
    referenceUnit: [...units][0]!,
    dataItemNames: [...dataItemNames].sort((left, right) => left.localeCompare(right)),
    ...(preflight ? { rows, warnings } : {}),
  };
}
