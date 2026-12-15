import { z } from "zod";

export const DATASET_CLASSIFICATIONS = ["能源类", "材料类", "建设类", "废物处理", "运输类", "过程类"] as const;
export const ACTIVITY_TYPES = ["生产混合", "消费混合"] as const;
export const MARKET_TYPES = ["市场", "市场组"] as const;
export const BOUNDARIES = ["摇篮到大门", "摇篮到消费", "大门到大门", "摇篮到大门+EOL"] as const;
export const TECHNOLOGY_LEVELS = ["前沿技术", "领先技术", "落后技术", "过期技术", "当前技术", "未定义"] as const;
export const LCI_METHODS = ["CUT_OFF", "APOS", "EN_15804", "CONSEQUENTIAL", "CONSEQUENTIAL_LONG"] as const;
export const QUALITY_METHODS = ["HiQLCD评价矩阵", "Ecoinvent评价矩阵"] as const;
export const LICENSE_TYPES = ["对所有用户与用途免费", "对某些用户与用途免费", "仅对会员免费", "许可费用", "其他"] as const;
export const LABELS = [
  "纺织", "塑料粒料", "汽车零部件", "基础能源", "通用", "其他能源", "热力", "煤炭及其制品", "电力", "油气及其制品",
  "核心材料", "钢铁", "有色金属", "建材", "基础原料", "黑色金属矿", "有色金属矿", "金属合金", "耐火材料", "冶金辅料",
  "化工", "化学品", "油漆涂料", "新三样", "光伏电池及其原辅料", "锂电池及其原辅料", "新能源汽车及其零部件", "加工制造",
  "机械", "电子电器", "其他电子电气", "电工装备", "电子元器件", "金属加工件", "废物处理", "废物处置", "其他", "包装材料",
  "供水", "运输",
] as const;
export const DATASET_TYPES = ["UPR-单一操作", "UPR-黑箱", "LCI结果", "部分终止系统", "避免的产品系统"] as const;
export const LCI_PRINCIPLES = ["归因型", "后果型", "带有归因特征的后果型", "不适用", "其他"] as const;
export const LCI_APPROACHES = [
  "分配 - 市场价值", "分配 - 高位发热量", "分配 - 低位发热量", "分配 - 㶲含量", "分配 - 元素含量", "分配 - 质量",
  "分配 - 体积", "分配 - 承受能力", "分配 - 边际因果关系", "分配 - 物理因果关系", "分配 - 100%归于主要功能",
  "分配 - 其他明确指定", "分配 - 平均分配", "分配 - 再生含量法", "替代 - 最佳可行技术", "替代 - 平均，按市场价格修正",
  "替代 - 平均，按技术性能修正", "替代 - 回收潜力法", "替代 - 平均，无修正", "替代 - 特定过程", "后果效应 - 其他",
  "不适用", "其他",
] as const;
export const COMPLETENESS = ["所有相关流已量化", "相关流存在缺失", "不适用", "未声明"] as const;
export const EXCHANGE_CATEGORIES = [
  "能源及能源介质（热电）", "原材料和燃料", "辅助材料", "废弃物（不可回收）", "产品", "副产品", "大气排放", "水体排放",
  "土壤排放", "自然资源（基本流输入）", "服务", "废弃物（可回收）",
] as const;

const text = (description: string) => z.string().trim().min(1, "Required: non-empty text").describe(description);
const optionalText = (description: string) => z.string().trim().min(1).optional().describe(description);
const date = (description: string) => z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u, "Use YYYY-MM-DD")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), "Not a calendar date")
  .describe(description);
const score = z.number().int().min(1).max(5);

export const basicSchema = z.object({
  product: text("产品：数据集产品名，不含路线、规格等拆解项"),
  technology_route: optionalText("技术路线/工艺路径"),
  material_composition: optionalText("材质/成分"),
  shape_state: optionalText("形状/状态"),
  specification: optionalText("规格型号（定量）"),
  application: optionalText("用途"),
  fuel_type: optionalText("燃料类型"),
  product_quality: optionalText("产品品质（定性）"),
  standard: optionalText("标准"),
  source: optionalText("来源"),
  additional_notes: optionalText("补充说明"),
  dataset_classification: z.enum(DATASET_CLASSIFICATIONS).optional().describe("数据集分类"),
  activity_type: z.enum(ACTIVITY_TYPES).optional().describe("活动类型"),
  reference_product: text("参考产品：与 exchanges 中分类为「产品」的一行 data_item 完全相同；编辑器里不存在时按 product_category_code 新建中间流"),
  market_type: z.enum(MARKET_TYPES).optional().describe("市场类型：消费混合时必填，生产混合时不填"),
  dataset_boundary: z.enum(BOUNDARIES).optional().describe("数据集边界"),
  product_process_description: optionalText("产品/过程说明信息"),
  activity_description: optionalText("活动说明信息"),
  activity_start: optionalText("活动开始边界"),
  activity_end: optionalText("活动结束边界"),
  synonyms: z.array(z.string().trim().min(1)).optional().describe("同义词"),
  description: optionalText("描述：数据来源、建模方式、边界外内容"),
  labels: z.array(z.enum(LABELS)).min(1, "Required: at least one label").optional().describe("标签"),
  start_date: date("开始时间（代表期起）").optional(),
  end_date: date("结束时间（代表期止）").optional(),
  geography: optionalText("地理位置：编辑器 location_code，例如 CN"),
  geography_description: optionalText("地理位置描述"),
  technology_level: z.enum(TECHNOLOGY_LEVELS).optional().describe("技术水平"),
  technical_purpose: optionalText("产品/过程技术目的"),
  technology_description: optionalText("技术描述"),
  lci_method: z.enum(LCI_METHODS).describe("LCI方法（系统模型）：按本数据集建模方法选"),
  quality_method: z.enum(QUALITY_METHODS).optional().describe("评价方法（数据质量评价矩阵）"),
  intended_application: optionalText("预期应用"),
  license_type: z.enum(LICENSE_TYPES).optional().describe("许可类型"),
}).strict();

export const modelingSchema = z.object({
  dataset_type: z.enum(DATASET_TYPES).optional().describe("数据集类型"),
  lci_method_principle: z.enum(LCI_PRINCIPLES).optional().describe("LCI 方法原则"),
  lci_method_principle_deviation: optionalText("LCI 方法原则的偏差/解释；无偏离写「无」"),
  lci_method_approach: z.enum(LCI_APPROACHES).optional().describe("LCI 建模方法"),
  lci_method_approach_deviation: optionalText("LCI 建模方法的偏差/解释；无偏离写「无」"),
  cutoff_principles: optionalText("数据取舍与完整性原则"),
  cutoff_deviation: optionalText("数据取舍与完整性原则的偏差/解释；无偏离写「无」"),
  use_advice: optionalText("数据集使用建议"),
  coverage_ratio: z.number().min(0).max(100).optional().describe("生产或供应的覆盖比例，0-100，单位 %"),
  completeness: z.enum(COMPLETENESS).optional().describe("产品模型完整性"),
}).strict();

export const sourceIdSchema = z.string().trim().regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i, "Expected a source UUID");

export const exchangeSchema = z.object({
  data_item: z.string().trim().min(1, "Required: non-empty text").max(255).regex(/^[^\r\n\0]*$/u, "Single line")
    .describe("数据项名称；编辑器里没有的数据项在写入时新建"),
  category: z.enum(EXCHANGE_CATEGORIES).describe("数据项分类；排放介质也用分类表达"),
  value: z.number().finite().describe("数值：相对参考产品产量的消耗量或产生量，不含单位"),
  unit: text("单位名称：必须是编辑器单位表里的名称，例如 kg、t、kWh、m3"),
  uncertainty: z.number().nonnegative().optional().describe("基础不确定性"),
  description: optionalText("描述：计算说明"),
  source_id: z.string().refine((value) => {
    const ids = value.split(",").map((id) => id.trim()).filter(Boolean);
    return ids.every((id) => sourceIdSchema.safeParse(id).success);
  }, "Expected comma-separated source UUIDs").optional().describe("引用来源 UUID（source-search，多个用英文逗号分隔）；每条交换行均应填写，来源须上传原件"),
  yield: z.number().finite().optional().describe("产量"),
  elementary_flow_id: optionalText("基本流ID（编辑器流 ID）"),
  datasetRef: z.string().trim().regex(/^(?!-)[^,\s]+$/u).optional().describe("environmental-data 返回的单条 datasetRef，与背景三元组二选一"),
  background_id: optionalText("背景记录 ID，须同时指定 data_version 和 system_model"),
  data_version: optionalText("背景数据源版本（source.version）"),
  system_model: optionalText("背景系统模型代码（systemModel.code）"),
  activity_quality: z.object({
    reliability: score, completeness: score, temporalCorrelation: score, geographicalCorrelation: score, technologyCorrelation: score,
  }).strict().optional().describe("活动数据质量，各项 1-5"),
  background_quality: z.object({
    temporalCorrelation: score, geographicalCorrelation: score, technologyCorrelation: score,
  }).strict().optional().describe("背景数据质量，各项 1-5"),
}).strict().meta({
  dependencies: {
    datasetRef: { not: { anyOf: [{ required: ["background_id"] }, { required: ["data_version"] }, { required: ["system_model"] }] } },
    background_id: ["data_version", "system_model"], data_version: ["background_id", "system_model"], system_model: ["background_id", "data_version"],
  },
});

export const processDocumentSchema = z.object({
  $schema: z.string().optional(),
  datasource: text("目标数据源名称或 ID（datasources-list）"),
  product_category_code: z.string().regex(/^\d{1,5}$/u, "CPC code: 1-5 digits").optional()
    .describe("参考产品中间流的 CPC 分类代码（product-categories-search）；编辑器里还没有参考流时必填"),
  basic: basicSchema.describe("基本信息"),
  modeling: modelingSchema.optional().describe("建模与验证；草稿可以先不填，提交前补齐"),
  exchanges: z.array(exchangeSchema).min(1, "Required: at least one exchange").describe("工序清单，每行一个输入或输出"),
}).strict();

export type ProcessDocument = z.infer<typeof processDocumentSchema>;

export interface DocumentIssue {
  pointer: string;
  code?: string;
  message: string;
  allowed?: string[];
}

export function jsonPointer(path: readonly PropertyKey[]): string {
  return path.map((part) => `/${String(part).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");
}

export function requiredMessage(issue: { input?: unknown }): string | undefined {
  return issue.input === undefined ? "Required" : undefined;
}

export function issuesFromZod(issues: readonly z.core.$ZodIssue[], prefix: readonly PropertyKey[] = []): DocumentIssue[] {
  return issues.map((issue) => {
    const values = "values" in issue && Array.isArray(issue.values) ? issue.values.map(String) : undefined;
    return {
      pointer: jsonPointer([...prefix, ...issue.path]) || "/",
      message: issue.message,
      ...(values ? { allowed: values } : {}),
    };
  });
}

export function processName(basic: ProcessDocument["basic"]): string {
  return [
    basic.product, basic.technology_route, basic.material_composition, basic.shape_state, basic.specification,
    basic.application, basic.fuel_type, basic.product_quality, basic.standard, basic.source, basic.additional_notes,
  ].filter(Boolean).join(",");
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function crossFieldIssues(raw: unknown, diagnoseIdOnly: boolean): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  const basic = record(record(raw).basic);
  const exchanges = Array.isArray(record(raw).exchanges) ? (record(raw).exchanges as unknown[]).map(record) : [];
  const trimmed = (value: unknown) => typeof value === "string" ? value.trim() : "";
  exchanges.forEach((row, index) => {
    const count = [row.background_id, row.data_version, row.system_model].filter(value => value !== undefined).length;
    if (diagnoseIdOnly && row.datasetRef === undefined && count === 1 && row.background_id !== undefined) return;
    if (row.datasetRef !== undefined ? count > 0 : count > 0 && count < 3) {
      issues.push({ pointer: `/exchanges/${index}/background_id`, code: "background_reference_incomplete",
        message: "Use datasetRef alone or provide background_id, data_version and system_model together" });
    }
  });
  if (basic.activity_type === "生产混合" && basic.market_type !== undefined) {
    issues.push({ pointer: "/basic/market_type", message: "Omit market_type when activity_type is 生产混合" });
  }
  if (basic.activity_type === "消费混合" && basic.market_type === undefined) {
    issues.push({ pointer: "/basic/market_type", message: "Required when activity_type is 消费混合", allowed: [...MARKET_TYPES] });
  }
  const start = trimmed(basic.start_date);
  const end = trimmed(basic.end_date);
  if (start && end && end < start) issues.push({ pointer: "/basic/end_date", message: "end_date is earlier than start_date" });
  const reference = trimmed(basic.reference_product);
  if (reference) {
    const rows = exchanges.filter((row) => row.category === "产品" && trimmed(row.data_item) === reference);
    const units = [...new Set(rows.map((row) => trimmed(row.unit)))];
    if (rows.length === 0) {
      issues.push({ pointer: "/basic/reference_product", message: "No exchange with category 产品 has this data_item" });
    } else if (units.length > 1) {
      issues.push({ pointer: "/basic/reference_product", message: `Reference product rows use several units: ${units.join(", ")}` });
    }
  }
  return issues;
}

export function validateProcessDocument(raw: unknown, diagnoseIdOnly = false):
  { document: ProcessDocument; issues: [] } | { document?: undefined; issues: DocumentIssue[] } {
  const parsed = processDocumentSchema.safeParse(raw, { error: requiredMessage });
  const issues = [...(parsed.success ? [] : issuesFromZod(parsed.error.issues)), ...crossFieldIssues(raw, diagnoseIdOnly)];
  return parsed.success && issues.length === 0 ? { document: parsed.data, issues: [] } : { issues };
}

export function processDocumentJsonSchema(): Record<string, unknown> {
  return {
    $id: "https://download.hiq.earth/cli/hiq-editor/schemas/process-document.schema.json",
    title: "HiQ Editor process document",
    ...z.toJSONSchema(processDocumentSchema, { target: "draft-7", io: "input" }) as Record<string, unknown>,
  };
}
