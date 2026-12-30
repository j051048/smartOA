export const fields = {
  CATEGORY:'报账类别', AMOUNT:'金额', DATE:'日期', PARTY:'交易主体', PROJECT:'项目',
  SIGNATURE:'签字', PAYMENT_TERMS:'付款条款', MATERIAL:'材料', APPROVAL:'事前审批', ACCEPTANCE:'验收',
  DEADLINE:'履行期限', LIABILITY:'违约责任', INVOICE:'发票', RECEIPT:'签收单', CONTRACT:'合同',
  BUDGET:'预算', QUALITY:'识别质量',
}
export const facts = {
  MISSING:'缺失', UNCERTAIN:'待核实', CONFLICT:'存在冲突', REQUIRED:'例行核对',
  PENDING:'处理中', WARNING:'预警', HIGH_RISK:'高风险',
}
const actions: Record<string,string> = {
  CONFIRM:'常规确认', COMPARE_ORIGINAL:'对照原件', REQUEST_SUPPLEMENT:'要求补件', REQUEST_REVIEW:'请负责人复核',
  VERIFY_AMOUNT:'核查金额', VERIFY_PARTIES:'核查交易主体', VERIFY_DATE:'核查日期', VERIFY_SIGNATURE:'核验签字',
  CHECK_DUPLICATE:'核查重复申报', CLARIFY_PAYMENT:'核实付款条件', CLARIFY_DEADLINE:'核实期限',
  CLARIFY_ACCEPTANCE:'核实验收条款', CLARIFY_LIABILITY:'核实违约责任', CHECK_BUDGET:'核对预算',
  CONFIRM_POLICY:'核对制度', ADD_APPROVAL:'补充事前审批', ADD_INVOICE:'补充发票', ADD_RECEIPT:'补充签收单',
  ADD_CONTRACT:'补充合同', REPLACE_SCAN:'更换扫描件',
}
export const actionLabel = (code: string | null) => code ? actions[code] || code : '—'

// Resolve only the evidence codes returned by the server. No document text is needed to label a sample.
const signals: Record<string,string> = {
  procurement:'采购', repair:'维修', rental:'租赁', service:'服务', travel:'差旅',
  formal_policy:'正式制度', pilot_policy:'试点制度', unconfirmed_policy:'制度待确认', band_boundary:'金额临界',
  too_many_files:'件数过多', unexpected_kind:'材料类别异常', count_met:'件数达标', budget_enabled:'启用预算',
  missing_invoice:'缺发票', missing_receipt:'缺签收单', missing_acceptance:'缺验收单', missing_contract:'缺合同',
  missing_approval:'缺审批凭据', missing_application_a:'缺 A 类申请', missing_application_b:'缺 B 类申请',
  missing_application_c:'缺 C 类申请', missing_minutes:'缺会议纪要', missing_material:'材料缺失',
  return_signature:'退回核签', return_amount:'退回核额', return_invoice:'退回核票', return_contract:'退回核对合同',
  return_quality:'退回重传', joint_amount:'联审金额', joint_allocation:'联审分摊', purchase_allocation:'采购分摊', purchase_quantities:'分批数量核对', joint_contract:'联审合同', joint_date:'联审日期',
  joint_duplicate:'联审查重', joint_incomplete:'联审未齐', joint_kind:'联审类别', joint_limit:'联审限额',
  joint_missing:'联审缺件', joint_party:'联审主体', manual_check:'人工核对', manual_correction:'人工修正',
  verify_signature:'逐份核签', negated:'含否定词', conditional:'含例外条件', unilateral:'单方约定',
  liability_waiver:'免责约定', liability_cap:'责任上限', deemed_acceptance:'默认验收', advance_payment:'提前付款',
  after_acceptance:'验收后付款', full_payment:'全额付款', late_charge:'逾期费用', warranty_excluded:'排除质保',
  school_a:'学校为甲方', school_b:'学校为乙方', school_unknown:'校方角色待定', counterparty_venue:'对方指定管辖',
  imbalance:'权责失衡', exemption:'免责', payment:'付款', acceptance:'验收', warranty:'质保', jurisdiction:'管辖地',
  multiple_contracts:'多份合同', contract_amount_mismatch:'合同金额不符', low_attention:'低关注',
  missing_evidence:'证据不足', low_confidence:'识别置信度低', duplicate_file:'原件重复', duplicate_text:'识别文本重复',
  duplicate_invoice:'发票重复', own_duplicate:'当前单据重复', invoice_amount_mismatch:'发票合计不符',
  receipt_amount_mismatch:'签收单合计不符', document_amount_mismatch:'凭证间金额不符',
  unit_price_at_or_above_limit:'单价达到预警值', line_amount_at_or_above_limit:'明细达到预警值',
  quantity_mismatch:'数量不符', item_names_differ:'品名不符', line_tax_mismatch:'行税额不符',
  tax_sum_mismatch:'税额合计不符', lines_tax_mismatch:'逐行税额不符', missing_tax:'缺税额',
  line_amount_mismatch:'行金额不符', lines_total_mismatch:'明细合计不符', missing_total:'缺合计',
  missing_line_amount:'缺行金额', missing_unit_price:'缺单价', ambiguous_amount:'金额不明',
  price_precision:'价格精度异常', incomplete_totals:'合计不完整', invalid_date:'日期异常', ambiguous_metadata:'关键信息不明',
  history_incomplete:'历史不全', invoice_number_format:'票号格式异常', missing_number:'缺票号',
  ambiguous_number:'票号不明', abnormal_invoice:'票据状态异常', credit_invoice:'红字票据', void_invoice:'作废票据', mixed_documents:'混合扫描', kind_mismatch:'类别不符',
  unknown_kind:'类别不明', recognition_failed:'识别失败', no_documents:'无凭证', missing_rows:'缺明细行',
  incomplete_row:'明细行不完整', ocr_joined_columns:'识别串列',
}
export const evidenceLabel = (codes: string[]) => codes.map(code => signals[code] || code).join(' · ')
