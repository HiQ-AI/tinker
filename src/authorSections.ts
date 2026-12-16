import { z } from "zod";
import { EditorClientError } from "./types.js";

const text = z.string().max(100_000);
const list = z.array(text);
const id = z.union([text, z.number().int()]);
const record = z.record(z.string(), z.unknown());
const nonempty = (value: object) => Object.keys(value).length > 0;
const allocation = new Set(["market value", "gross calorific value", "net calorific value", "exergetic content", "element content",
  "mass", "volume", "ability to bear", "marginal causality", "physical causality", "100% to main function", "other explicit assignment",
  "equal distribution", "recycled content"].map(value => `Allocation - ${value}`));
const substitution = new Set(["BAT", "average, market price correction", "average, technical properties correction",
  "recycling potential", "average, no correction", "specific"].map(value => `Substitution - ${value}`));

export function allowedApproach(principle: unknown, approach: string): boolean {
  const consequential = approach === "Consequential effects - other";
  switch (principle) {
    case "ATTRIBUTIONAL": return allocation.has(approach) || substitution.has(approach);
    case "CONSEQUENTIAL": return consequential || substitution.has(approach);
    case "CONSEQUENTIAL_WITH_ATTRIBUTIONAL": return consequential || allocation.has(approach) || substitution.has(approach);
    case "NOT_APPLICABLE": return approach === "Not applicable";
    case "OTHER": return approach === "Other";
    default: return false;
  }
}
const encoded = (array: boolean) => text.refine(value => {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === "object" && Array.isArray(parsed) === array;
  } catch { return false; }
}, array ? "Pass a JSON-encoded array" : "Pass a JSON-encoded name object");

const basic = z.strictObject({
  datasetCategory: text, boundaryId: id, specialType: text, marketType: text.nullable(), nameExtend: encoded(false),
  synonyms: list, tagNames: list, startBoundary: text, endBoundary: text, productProcessDescription: text,
  activityDescription: text, descriptionGeneral: text, industryIds: text, industrySelections: z.record(z.string(), text),
  lcaReportSourceId: list, startDate: z.iso.date(), endDate: z.iso.date(), isValidity: z.boolean(), descriptionDate: text,
  locationId: text, descriptionLocation: text, technicalLevel: id, technicalPurpose: text, descriptionTechnology: text,
  macroValue: id, descriptionMacro: text, dataQualityMethodId: text.min(1), dataQualityDescription: text, files: z.array(record),
}).partial().refine(nonempty);

const management = z.strictObject({
  referenceSource: text, commissionerContactId: text, commissionerContactName: text, intendedApplication: text,
  isRawData: z.number().int(), dataSetGeneratorId: text, dataSetGenerator: text, dataSetGeneratorType: text,
  dataSetSubGeneratorId: text, dataSetSubGenerator: text, copyright: id, dataGeneratorOtherContent: text,
  dataSetDocumentorId: text, dataSetDocumentor: text, dataSetDocumentorType: text, isLead: z.boolean(),
  dataSetFormatSourceId: text, convertedOriginalDataSetFromSourceId: list, officialApprovalSourceId: text,
  workflowAndPublicationStatus: text, unchangedRePublicationSourceId: list, registrationAuthorityContactId: text,
  registrationAuthorityContactName: text, ownerContactId: text, ownerContactName: text, exclusiveAccessContactIds: text,
  exclusiveAccessContactNames: text, licenseType: text, accessUseRestrictions: text,
}).partial();

const modeling = z.strictObject({
  lciMethod: z.strictObject({ dataSetId: text, lciMethodId: text, lciMethodPrinciple: text, lciMethodDeviate: text }).partial().refine(nonempty),
  dataSource: z.strictObject({ dataCompleteness: text, dataSelection: text, dataTreatment: text, coverageRatio: z.number(),
    samplingProcedure: text, dataCollectionPeriod: text }).partial().refine(nonempty),
  integrity: text, modellingConstants: text, deviationFromModellingConstants: text, lcaMethodologyReportSourceId: list,
  deviationFromCutOffPrinciples: text, deviationFromSelectionPrinciples: text, deviationFromTreatmentPrinciples: text,
  dataHandlingReportSourceId: list, uncertaintyAdjustments: text, useAdviceForDataSet: text, completenessOtherProblemField: text,
  deviationFromLCIMethodApproaches: text, completenessElementaryFlows: encoded(true), complianceDeclarations: encoded(true),
  lciMethodApproaches: text, sourceInfos: z.array(z.object({ id: text.min(1) }).passthrough()),
}).partial().refine(nonempty);

export const draftSections = {
  basicInformation: basic.optional(), managementInformation: management.extend({ suggest: text.optional() }).refine(nonempty).optional(),
  modelingAndValidation: modeling.optional(),
};
export const workspacePatch = z.union([
  z.strictObject({ basicInformation: basic }), z.strictObject({ managementInformation: management.refine(nonempty) }),
  z.strictObject({ modelingAndValidation: modeling }),
  z.strictObject({ descriptionGeneral: text, productProcessDescription: text, activityDescription: text,
    descriptionTechnology: text, descriptionLocation: text }).partial().refine(nonempty),
]);

export function scalarSections(value: unknown) {
  const result = z.strictObject(draftSections).safeParse(value);
  if (!result.success) throw new EditorClientError("validation", result.error.message, "invalid_arguments");
  return result.data;
}

export function containsPatch(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length &&
    expected.every((entry, i) => containsPatch(actual[i], entry));
  if (expected !== null && typeof expected === "object") return actual !== null && typeof actual === "object" &&
    Object.entries(expected).every(([key, value]) => containsPatch((actual as Record<string, unknown>)[key], value));
  return actual === expected || (typeof actual === "number" && String(actual) === expected) ||
    (typeof expected === "number" && String(expected) === actual);
}