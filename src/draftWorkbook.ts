import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type ExcelJS from "exceljs";
import ExcelJSBare from "exceljs/lib/exceljs.bare.js";
import { assetDirectory } from "./installation.js";
import type { ProcessDocument } from "./processDocument.js";
import { EditorClientError } from "./types.js";

const TEMPLATE = join(assetDirectory, "templates", "process_import_cn.xlsx");

type Basic = ProcessDocument["basic"];
type Modeling = ProcessDocument["modeling"];

const BASIC_LABELS: Record<keyof Basic, string> = {
  product: "产品",
  technology_route: "技术路线/工艺路径",
  material_composition: "材质/成分",
  shape_state: "形状/状态",
  specification: "规格型号（定量）",
  application: "用途",
  fuel_type: "燃料类型",
  product_quality: "产品品质（定性）",
  standard: "标准",
  source: "来源",
  additional_notes: "补充说明",
  dataset_classification: "数据集分类",
  activity_type: "活动类型",
  reference_product: "参考产品",
  market_type: "市场类型",
  dataset_boundary: "数据集边界",
  product_process_description: "产品/过程说明信息",
  activity_description: "活动说明信息",
  activity_start: "活动开始边界",
  activity_end: "活动结束边界",
  synonyms: "同义词",
  description: "描述",
  labels: "标签",
  start_date: "开始时间",
  end_date: "结束时间",
  geography: "地理位置",
  geography_description: "地理位置描述",
  technology_level: "技术水平",
  technical_purpose: "产品/过程技术目的",
  technology_description: "技术描述",
  lci_method: "LCI方法",
  quality_method: "评价方法",
  intended_application: "预期应用",
  license_type: "许可类型",
};

const MODELING_LABELS: Record<keyof Modeling, string> = {
  dataset_type: "数据集类型",
  lci_method_principle: "LCI 方法原则",
  lci_method_principle_deviation: "LCI 方法原则的偏差/解释",
  lci_method_approach: "LCI 建模方法",
  lci_method_approach_deviation: "LCI 建模方法的偏差/解释",
  cutoff_principles: "数据取舍与完整性原则",
  cutoff_deviation: "数据取舍与完整性原则的偏差/解释",
  use_advice: "数据集使用建议",
  coverage_ratio: "生产或供应的覆盖比例",
  completeness: "产品模型完整性",
};

const ITEM_COLUMNS = ["数据项名称", "数据项分类", "数值", "单位名称", "基础不确定性", "描述", "产量", "基本流ID", "背景数据唯一ID", "活动数据质量", "背景数据质量"];

let templateBytes: Promise<Buffer> | undefined;
let locationCodes: Promise<Set<string>> | undefined;

async function loadTemplate(): Promise<ExcelJS.Workbook> {
  templateBytes ??= readFile(TEMPLATE).catch((error: unknown) => {
    templateBytes = undefined;
    throw new EditorClientError("config", `Bundled Editor template is missing: ${error instanceof Error ? error.message : String(error)}`);
  });
  const workbook = new ExcelJSBare.Workbook();
  await workbook.xlsx.load(Uint8Array.from(await templateBytes).buffer);
  return workbook;
}

function sheet(workbook: ExcelJS.Workbook, name: string): ExcelJS.Worksheet {
  const found = workbook.getWorksheet(name);
  if (!found) throw new EditorClientError("config", `Bundled Editor template has no '${name}' sheet.`);
  return found;
}

export function templateLocationCodes(): Promise<Set<string>> {
  locationCodes ??= loadTemplate().then((workbook) => {
    const codes = new Set<string>();
    sheet(workbook, "地理位置字典").eachRow((row, rowNumber) => {
      const code = row.getCell(2).text.trim();
      if (rowNumber > 2 && code) codes.add(code);
    });
    return codes;
  }).catch((error: unknown) => {
    locationCodes = undefined;
    throw error;
  });
  return locationCodes;
}

function fillLabelled(target: ExcelJS.Worksheet, labels: Record<string, string>, values: Record<string, string | undefined>): void {
  const rows = new Map<string, number>();
  target.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    rows.set(row.getCell(1).text.trim(), rowNumber);
    row.getCell(2).value = null;
  });
  for (const [key, label] of Object.entries(labels)) {
    const rowNumber = rows.get(label);
    if (!rowNumber) throw new EditorClientError("config", `Bundled Editor template has no '${label}' row in '${target.name}'.`);
    const value = values[key];
    if (value !== undefined) target.getCell(rowNumber, 2).value = value;
  }
}

export async function buildDraftWorkbook(document: ProcessDocument): Promise<Buffer> {
  const workbook = await loadTemplate();
  const { basic, modeling } = document;
  fillLabelled(sheet(workbook, "基本信息"), BASIC_LABELS, {
    ...basic,
    synonyms: basic.synonyms?.join(";"),
    labels: basic.labels.join(";"),
    start_date: `${basic.start_date} 00:00:00`,
    end_date: `${basic.end_date} 00:00:00`,
  });
  fillLabelled(sheet(workbook, "建模与验证"), MODELING_LABELS, { ...modeling, coverage_ratio: String(modeling.coverage_ratio) });
  const items = sheet(workbook, "P-工序");
  const header = ITEM_COLUMNS.map((_, index) => items.getRow(1).getCell(index + 1).text.trim());
  if (header.join("|") !== ITEM_COLUMNS.join("|")) {
    throw new EditorClientError("config", `Bundled Editor template process columns differ: ${header.join(", ")}`);
  }
  items.eachRow((row, rowNumber) => {
    if (rowNumber > 1) row.eachCell((cell) => { cell.value = null; });
  });
  document.exchanges.forEach((row, index) => {
    items.getRow(index + 2).values = [
      row.data_item,
      row.category,
      String(row.value),
      row.unit,
      row.uncertainty === undefined ? null : String(row.uncertainty),
      row.description ?? null,
      row.yield === undefined ? null : String(row.yield),
      row.elementary_flow_id ?? null,
      row.background_id ?? null,
      row.activity_quality ? JSON.stringify(row.activity_quality) : null,
      row.background_quality ? JSON.stringify(row.background_quality) : null,
    ];
  });
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
