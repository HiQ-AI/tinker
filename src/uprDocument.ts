import readXlsxFile from "read-excel-file/node";
import { EditorClientError } from "./types.js";

type Fields = Record<string, unknown>;
type Loss = { sheet: string; row: number; column: number; reason: string };

const basicColumns = new Map([
  ["数据集名称", "product"], ["Process name", "product"], ["产品", "product"], ["Product", "product"],
  ["技术路线/工艺路径", "technology_route"], ["Technology route", "technology_route"],
  ["材质/成分", "material_composition"], ["Material/Composition", "material_composition"],
  ["形状/状态", "shape_state"], ["Shape/State", "shape_state"],
  ["规格型号（定量）", "specification"], ["Specifications and models (Quantitative)", "specification"],
  ["用途", "application"], ["Application", "application"],
  ["燃料类型", "fuel_type"], ["Fuel type", "fuel_type"],
  ["产品品质（定性）", "product_quality"], ["Product quality (Qualitative)", "product_quality"],
  ["标准", "standard"], ["Standard", "standard"],
  ["来源", "source"], ["Source", "source"],
  ["补充说明", "additional_notes"], ["Additional notes", "additional_notes"],
  ["数据集分类", "dataset_classification"], ["Dataset Classification", "dataset_classification"], ["Dataset classification", "dataset_classification"],
  ["活动类型", "activity_type"], ["Mix type", "activity_type"],
  ["参考产品", "reference_product"], ["Reference product", "reference_product"],
  ["市场类型", "market_type"], ["Market type", "market_type"],
  ["数据集边界", "dataset_boundary"], ["Dataset boundary", "dataset_boundary"],
  ["产品/过程说明信息", "product_process_description"], ["Product/Process description information", "product_process_description"],
  ["活动说明信息", "activity_description"], ["Activity description information", "activity_description"],
  ["活动开始边界", "activity_start"], ["Included activities starts", "activity_start"],
  ["活动结束边界", "activity_end"], ["Included activities ends", "activity_end"],
  ["同义词", "synonyms"], ["Synonym", "synonyms"],
  ["描述", "description"], ["Description", "description"],
  ["标签", "labels"], ["Label", "labels"],
  ["数据收集开始时间", "start_date"], ["开始时间", "start_date"], ["Begin time", "start_date"],
  ["数据收集结束时间", "end_date"], ["结束时间", "end_date"], ["End time", "end_date"],
  ["地理位置", "geography"], ["Geography", "geography"],
  ["地理位置描述", "geography_description"], ["Geography description", "geography_description"],
  ["技术水平", "technology_level"], ["Technology level", "technology_level"],
  ["产品/过程技术目的", "technical_purpose"], ["Technical purpose of product or process", "technical_purpose"],
  ["技术描述", "technology_description"], ["Technology description", "technology_description"],
  ["LCI方法", "lci_method"], ["System Model", "lci_method"], ["System model", "lci_method"],
  ["评价方法", "quality_method"], ["Assessment methodology", "quality_method"],
  ["预期应用", "intended_application"], ["Intended applications", "intended_application"],
  ["许可类型", "license_type"], ["License type", "license_type"],
]);

const modelingColumns = new Map([
  ["数据集类型", "dataset_type"], ["Type of data set", "dataset_type"],
  ["LCI 方法原则", "lci_method_principle"], ["LCI method principle", "lci_method_principle"],
  ["LCI 方法原则的偏差/解释", "lci_method_principle_deviation"], ["Deviation from LCI method principle / explanations", "lci_method_principle_deviation"],
  ["LCI 建模方法", "lci_method_approach"], ["LCI method approaches", "lci_method_approach"],
  ["LCI 建模方法的偏差/解释", "lci_method_approach_deviation"], ["Deviations from LCI method approaches / explanations", "lci_method_approach_deviation"],
  ["数据取舍与完整性原则", "cutoff_principles"], ["Data cut-off and completeness principles", "cutoff_principles"],
  ["数据取舍与完整性原则的偏差/解释", "cutoff_deviation"], ["Deviation from data cut-off and completeness principles / explanations", "cutoff_deviation"],
  ["数据集使用建议", "use_advice"], ["Use advice for data set", "use_advice"],
  ["生产或供应的覆盖比例", "coverage_ratio"], ["Percentage supply or production covered", "coverage_ratio"],
  ["产品模型完整性", "completeness"], ["Completeness product model", "completeness"],
]);

const exchangeColumns = new Map([
  ["数据项名称", "data_item"], ["Material name", "data_item"],
  ["数据项分类", "category"], ["Exchange type", "category"],
  ["数值", "value"], ["Value", "value"],
  ["单位名称", "unit"], ["Unit", "unit"],
  ["基础不确定性", "uncertainty"], ["Basic Uncertainty", "uncertainty"],
  ["描述", "description"], ["Exchange description", "description"],
  ["产量", "yield"], ["Yield", "yield"],
  ["基本流ID", "elementary_flow_id"], ["Elementary flow ID", "elementary_flow_id"],
  ["背景数据唯一ID", "background_id"], ["Background data unique ID", "background_id"],
  ["活动数据质量", "activity_quality"], ["Activity data quality", "activity_quality"],
  ["背景数据质量", "background_quality"], ["Background data quality", "background_quality"],
]);

function cellValue(key: string, cell: unknown) {
  if (cell instanceof Date) return cell.toISOString().slice(0, 10);
  const text = String(cell).trim();
  if (["coverage_ratio", "value", "yield", "uncertainty"].includes(key)) return Number(text);
  if (key === "labels" || key === "synonyms") return text.split(";").map(part => part.trim()).filter(Boolean);
  if (key === "activity_quality" || key === "background_quality") return JSON.parse(text);
  return text;
}

export async function convertWorkbook(bytes: Buffer, datasource: string) {
  let sheets;
  try {
    sheets = await readXlsxFile(bytes);
  } catch (error) {
    throw new EditorClientError("validation", `Cannot read XLSX: ${String(error)}`, "invalid_xlsx");
  }
  const basic: Fields = {}, modeling: Fields = {};
  const exchanges: Fields[] = [];
  const unmapped: Loss[] = [];
  const locations = new Map<string, Omit<Loss, "reason">>();
  for (const { sheet, data } of sheets) {
    const name = sheet.trim().toLowerCase();
    const section = ["基本信息", "basic information"].includes(name) ? "basic"
      : ["建模与验证", "modeling and verification"].includes(name) ? "modeling" : undefined;
    const process = name.startsWith("p-");
    if (["填写说明", "基本信息字段说明", "建模与验证字段说明", "工序字段说明", "质量评价说明", "地理位置字典", "基本流ID查询"].includes(sheet)) continue;
    if (process && sheets.filter(item => /^p-/i.test(item.sheet)).length > 1) {
      unmapped.push({ sheet, row: 1, column: 1, reason: "Process documents combine all P- sheets into one exchange table" });
    }
    data.forEach((cells, i) => {
      if (!i && (section || process)) return;
      const target = section === "basic" ? basic : section === "modeling" ? modeling : {};
      cells.forEach((cell, j) => {
        if (cell == null || String(cell).trim() === "" || (section && [0, 2, 3].includes(j))) return;
        const at = { sheet, row: i + 1, column: j + 1 };
        const label = String(section ? cells[0] : data[0][j]).trim();
        const key = section ? (j === 1 ? (section === "basic" ? basicColumns : modelingColumns).get(label) : undefined)
          : process ? exchangeColumns.get(label) : undefined;
        if (!key || Object.hasOwn(target, key)) {
          unmapped.push({ ...at, reason: key ? `Duplicate ${key}` : `No process field for ${label}` });
          return;
        }
        locations.set(`/${section ?? `exchanges/${exchanges.length}`}/${key}`, at);
        try {
          target[key] = cellValue(key, cell);
        } catch {
          unmapped.push({ ...at, reason: `Invalid JSON for ${key}` });
        }
      });
      if (process && Object.keys(target).length) exchanges.push(target);
    });
  }
  return { candidate: { datasource, basic, modeling, exchanges }, unmapped, locations };
}
