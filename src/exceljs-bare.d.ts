/** ExcelJS 4.4.0's published document-workbook entry omits streaming readers. */
declare module "exceljs/lib/exceljs.bare.js" {
  import type { Workbook } from "exceljs";

  const ExcelJS: { Workbook: typeof Workbook };
  export default ExcelJS;
}
