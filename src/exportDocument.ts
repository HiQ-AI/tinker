import { basicSchema, exchangeSchema, modelingSchema } from "./processDocument.js";

type Fields = Record<string, unknown>;
const bookkeeping = new Set([
  "id", "createTime", "createId", "updateId", "updateTime", "deleteTime", "deleteId", "isDeleted", "tenantId",
  "processId", "coreId", "categoryId", "unitId", "unitGroupId", "referenceFlowId", "locationId", "elementId",
]);
const categories = new Map([
  ["15889391711698944", "能源及能源介质（热电）"], ["15889393230266368", "原材料和燃料"],
  ["15889394206359552", "辅助材料"], ["15889396600848385", "废弃物（不可回收）"],
  ["1638788913957044224", "产品"], ["1638791569190551552", "副产品"],
  ["1638791739298938880", "大气排放"], ["1638791982526627840", "水体排放"],
  ["1830432202287087616", "自然资源（基本流输入）"], ["1830432391198539776", "服务"],
  ["1833796893113712640", "废弃物（可回收）"],
]);

const basicPaths = {
  product: "nameExtend.name", technology_route: "nameExtend.technologyroadProcessroute",
  material_composition: "nameExtend.materialComponent", shape_state: "nameExtend.shapeState",
  specification: "nameExtend.modelSpecification", application: "nameExtend.useFor", fuel_type: "nameExtend.fuelType",
  product_quality: "nameExtend.productQuality", standard: "nameExtend.standard", source: "nameExtend.resource",
  additional_notes: "nameExtend.extendDes", dataset_classification: "datasetCategory", activity_type: "categoryName",
  reference_product: "referenceProduct", market_type: "marketType", dataset_boundary: "boundaryName",
  product_process_description: "productProcessDescription", activity_description: "activityDescription",
  activity_start: "startBoundary", activity_end: "endBoundary", synonyms: "synonyms", description: "descriptionGeneral",
  labels: "tagNames", start_date: "startDate", end_date: "endDate", geography: "locationShortName",
  geography_description: "descriptionLocation", technology_level: "technicalLevelName", technical_purpose: "technicalPurpose",
  technology_description: "descriptionTechnology", lci_method: "fromData", quality_method: "dataQualityMethodName",
};
const modelingPaths = {
  dataset_type: "lciMethod.dataSetId", lci_method_principle: "lciMethod.lciMethodPrinciple",
  lci_method_principle_deviation: "lciMethod.lciMethodDeviate", lci_method_approach: "lciMethodApproaches",
  lci_method_approach_deviation: "deviationFromLCIMethodApproaches", cutoff_principles: "dataSource.dataCompleteness",
  cutoff_deviation: "deviationFromCutOffPrinciples", use_advice: "useAdviceForDataSet",
  coverage_ratio: "dataSource.coverageRatio", completeness: "integrity",
};
const exchangePaths = {
  data_item: "materialName", category: "categoryName", value: "val", unit: "unitName", description: "description",
  source_id: "sourceId", yield: "production", elementary_flow_id: "lciElementId", background_id: "upElementId",
  data_version: "dataVersion", system_model: "upElementSystemModel",
  uncertainty: "jsonbData.basicUncertainty", activity_quality: "jsonbData.dataQuality.score.indicatorScores",
  background_quality: "jsonbData.backgroundDataQuality.score.indicatorScores",
};

function fields(value: unknown): Fields {
  return value && typeof value === "object" ? value as Fields : {};
}

const labels = new Map([
  ["MARKET", "市场"], ["MARKET_GROUP", "市场组"], ["ENERGY_TYPE", "能源类"], ["MATERIAL_TYPE", "材料类"],
  ["CONSTRUCTION_TYPE", "建设类"], ["WASTE_TREATMENT", "废物处理"], ["TRANSPORT_TYPE", "运输类"], ["PROCESSING_TYPE", "过程类"],
  ["FREE_ALL", "对所有用户与用途免费"], ["FREE_SOME", "对某些用户与用途免费"], ["FREE_MEMBERS", "仅对会员免费"],
  ["LICENSE_FEE", "许可费用"], ["OTHER", "其他"],
]);

function convert(key: string, value: unknown) {
  if (["market_type", "dataset_classification", "license_type"].includes(key)) return labels.get(String(value)) ?? value;
  if (["value", "yield", "uncertainty", "coverage_ratio"].includes(key)) return Number(value);
  if (key === "start_date" || key === "end_date") {
    if (typeof value === "number") return new Date(value + 8 * 3600000).toISOString().slice(0, 10);
    return String(value).slice(0, 10);
  }
  if ((key === "labels" || key === "synonyms") && typeof value === "string") return value.split(";").filter(Boolean);
  if ((key === "activity_quality" || key === "background_quality") && Array.isArray(value)) {
    return Object.fromEntries(value.map(item => [String(item.indicatorCode).toLowerCase().replace(/_(.)/g, (_, c) => c.toUpperCase()), item.value]));
  }
  return value;
}

export function exportDocument(meta: Fields, base: Fields, model: Fields, management: Fields, cores: Fields[], items: Fields[]) {
  const unmapped: { pointer: string; reason: string }[] = [];
  function project(source: Fields, prefix: string, paths: Record<string, string>, shape: Record<string, { safeParse(value: unknown): { success: boolean }; isOptional(): boolean }>) {
    const result: Fields = {};
    const used = new Set<string>();
    for (const [key, path] of Object.entries(paths)) {
      const raw = path.split(".").reduce<unknown>((obj, field) => fields(obj)[field], source);
      if (raw == null || raw === "") continue;
      used.add(path);
      const value = convert(key, raw);
      if (shape[key].isOptional() && !shape[key].safeParse(value).success) {
        unmapped.push({ pointer: `${prefix}/${path.replaceAll(".", "/")}`, reason: `Resolve the Editor value to a valid ${key}` });
      } else result[key] = value;
    }
    function report(obj: Fields, path: string) {
      for (const [key, value] of Object.entries(obj)) {
        const field = path + key;
        if (bookkeeping.has(field) || used.has(field) || value == null || value === "" || (Array.isArray(value) && !value.length)) continue;
        if (typeof value === "object" && !Array.isArray(value)) report(fields(value), `${field}.`);
        else unmapped.push({ pointer: `${prefix}/${field.replaceAll(".", "/")}`, reason: "Not represented in the process document" });
      }
    }
    report(source, "");
    return result;
  }
  const basic = project(base, "/basicInformation", basicPaths, basicSchema.shape);
  basic.product ??= base.name;
  basic.reference_product ??= meta.referenceProduct ?? base.middleFlowName;
  basic.lci_method ??= meta.systemModel ?? fields(model.lciMethod).lciMethodId;
  if (basic.market_type && !basic.activity_type) basic.activity_type = "消费混合";
  Object.assign(basic, project(management, "/managementInformation", { intended_application: "intendedApplication", license_type: "licenseType" }, basicSchema.shape));
  const modeling = project(model, "/modelingAndValidation", modelingPaths, modelingSchema.shape);
  cores.forEach((core, index) => project(core, `/cores/${index}`, {}, {}));
  const exchanges = items.map((item, index) => {
    const row = project(item, `/items/${index}`, exchangePaths, exchangeSchema.shape);
    row.data_item ??= item.elementName;
    row.category ??= categories.get(String(item.categoryId));
    if (row.category === "产品" && item.isReferenceProduct) basic.reference_product ??= row.data_item;
    if (row.elementary_flow_id && !["大气排放", "水体排放", "土壤排放", "自然资源（基本流输入）"].includes(String(row.category))) {
      delete row.elementary_flow_id;
      unmapped.push({ pointer: `/items/${index}/lciElementId`, reason: "Not an elementary flow; the Editor resolves the product flow by name" });
    }
    return row;
  });
  const datasource = meta.dataAttribution ?? management.dataAttribution ?? base.dataAttribution;
  return { candidate: { datasource, basic, modeling, exchanges }, unmapped };
}
