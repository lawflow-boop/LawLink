"use client";
import { CourtContactInput } from "./court-contact-input";

import { ColleaguePicker } from "@/components/matters/colleague-picker";

/**
 * v0.27: 由"编辑团队"扩展为"编辑案件"。
 *
 * - 基本信息：title / 案由 / 标的额 / 我方地位（收案日期 readonly）
 * - 团队：主办只读，协办与助理可调整
 *
 * 仅提交改动过的部分，基本信息、程序与团队同事务保存。
 */
import { CustomFieldInputs, type FieldDef } from "./custom-fields-panel";
import { useState, useTransition, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Plus, X } from "lucide-react";
import type {
  LitigationStanding,
  MatterCategory,
  PartyRole,
  PartyType,
  ProcedureType
} from "@prisma/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import {
  litigationStandingLabel,
  matterCategoryLabel,
  partyTypeLabel,
  procedureToStandingOptions,
  procedureTypeLabel
} from "@/lib/enums";
import {
  standingsByCategory
} from "@/lib/procedures-by-category";
import {
  saveMatterDetails
} from "@/server/matters/actions";
import { EnterpriseNameInput } from "@/components/matters/enterprise-name-input";
import { PERSON_ID_TYPES, clientIdTypeLabel, personIdError, sanitizePersonIdInput } from "@/lib/clients/person-id";
import { CauseCombobox } from "@/app/(app)/matters/_components/cause-combobox";
import { cn, formatDate } from "@/lib/utils";
import { matterCategoryKind } from "@/lib/enums";
import { JurisdictionSelect } from "@/app/(app)/intakes/_components/jurisdiction-select";
import {
  agencyOptionsForProcedure,
  isAgencyAllowedForProcedure,
  isNationalAgency
} from "@/lib/china-regions";
import { actionErrorMessage } from "@/lib/action-error";

type UserOption = { id: string; name: string; role: string; roleName?: string; isTeammate?: boolean; active?: boolean };

type MatterMeta = {
  firmCaseNo: string | null;
  intakeDate: Date | null;
  category: MatterCategory;
  title: string;
  causeId: string | null;
  causeFreeText: string | null;
  claimAmount: number | null;
  ourStanding: LitigationStanding | null;
  teamAccessRestricted?: boolean;
};

type ProcedureMeta = {
  id: string;
  type: ProcedureType;
  customLabel: string | null;
  jurisdiction: string | null;
  handlingAgency: string | null;
  caseNumber: string | null;
  presidingJudge: string | null;
  presidingJudgeContact: string | null;
  judgeAssistant: string | null;
  judgeAssistantContact: string | null;
  ourStanding: LitigationStanding | null;
  acceptedAt: Date | null;
  concludedAt: Date | null;
  procedureParties: ProcedurePartyRow[];
};

type PartyLite = {
  id: string;
  role: PartyRole;
  standing: LitigationStanding | null;
  ordinal: number;
  name: string;
  partyType: PartyType;
  idType?: string | null;
  idNumber: string | null;
  phone: string | null;
  address: string | null;
  legalRep: string | null;
  contactName: string | null;
  enterpriseSocialCode: string | null;
};

type ProcedurePartyRow = {
  id: string;
  partyId: string;
  standing: LitigationStanding;
  ordinal: number;
  party: PartyLite;
};

type PartyEditDraft = {
  partyId: string;
  name: string;
  role: PartyRole;
  partyType: PartyType;
  idType: string;
  idNumber: string;
  enterpriseSocialCode: string;
  legalRep: string;
  contactName: string;
  phone: string;
  address: string;
};

type NewProcedurePartyDraft = {
  tempId: string;
  existingPartyId: string | null;
  name: string;
  role: PartyRole;
  partyType: PartyType;
  idType: string;
  idNumber: string;
  enterpriseSocialCode: string;
  standings: LitigationStanding[];
};

type Props = {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  matterId: string;
  matterMeta: MatterMeta;
  customFieldDefs?: FieldDef[];
  customValues?: Record<string, string>;
  currentProcedure?: ProcedureMeta | null;
  parties: PartyLite[];
  currentOwnerId: string;
  currentMembers: { userId: string; role: "LEAD" | "CO_LEAD" | "ASSISTANT"; name: string }[];
  userOptions: UserOption[];
  canEditMatterInfo: boolean;
  canManageTeam: boolean;
  canManageProcedure?: boolean;
};

const formControlClass =
  "ll-form-control h-9 border-[#CFD7D3] bg-white text-[13px]";

const formSectionClass =
  "space-y-3 rounded-md border border-[#DDE3E0] bg-[#F4F6F5] p-3 shadow-[0_1px_2px_rgba(15,23,42,0.04)]";
const nestedPanelClass = "rounded-md border border-[#DDE3E0] bg-white";
const formLabelClass = "text-[12px] font-medium text-muted-foreground";

const PARTY_ROLE_LABEL: Record<PartyRole, string> = {
  CLIENT_PARTY: "客户",
  OPPOSING_PARTY: "相对方",
  THIRD_PARTY: "第三人",
  CO_LITIGANT: "共同诉讼人",
  AGENT: "代理人",
  WITNESS: "证人",
  OTHER: "其他"
};

const PARTY_ROLE_OPTIONS: PartyRole[] = [
  "CLIENT_PARTY",
  "OPPOSING_PARTY",
  "THIRD_PARTY"
];

const PARTY_TYPE_OPTIONS: PartyType[] = [
  "NATURAL_PERSON",
  "COMPANY",
  "PARTNERSHIP",
  "INDIVIDUAL_BUSINESS",
  "INSTITUTION",
  "SOCIAL_ORG",
  "GOVERNMENT",
  "OTHER_ORG"
];

const REQUIRED_STANDINGS_BY_PROCEDURE: Partial<Record<ProcedureType, LitigationStanding[]>> = {
  FIRST_INSTANCE: ["PLAINTIFF", "DEFENDANT"],
  REMAND_FIRST: ["PLAINTIFF", "DEFENDANT"],
  SECOND_INSTANCE: ["APPELLANT", "APPELLEE"],
  REMAND_SECOND: ["APPELLANT", "APPELLEE"],
  RETRIAL_REVIEW: ["RETRIAL_APPLICANT", "RETRIAL_RESPONDENT"],
  RETRIAL: ["RETRIAL_APPLICANT", "RETRIAL_RESPONDENT"],
  PROSECUTORIAL_SUPERVISION: ["RETRIAL_APPLICANT", "RETRIAL_RESPONDENT"],
  COMMERCIAL_ARBITRATION: ["ARBITRATION_CLAIMANT", "ARBITRATION_RESPONDENT"],
  LABOR_ARBITRATION: ["ARBITRATION_CLAIMANT", "ARBITRATION_RESPONDENT"],
  ENFORCEMENT: ["ENFORCEMENT_APPLICANT", "EXECUTED_PERSON"],
  ENFORCEMENT_OBJECTION: ["ENFORCEMENT_APPLICANT", "EXECUTED_PERSON"],
  ADMIN_RECONSIDERATION: [
    "ADMIN_RECONSIDERATION_APPLICANT",
    "ADMIN_RECONSIDERATION_RESPONDENT"
  ],
  NON_LITIGATION_PHASE: ["NON_LITIGATION_PARTY"],
  CUSTOM: ["NON_LITIGATION_PARTY"]
};

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-[12px] font-semibold text-muted-foreground">
      {children}
    </h3>
  );
}

const ARBITRATION_TYPES: ProcedureType[] = [
  "COMMERCIAL_ARBITRATION",
  "LABOR_ARBITRATION",
  "ARBITRATION_SET_ASIDE",
  "ARBITRATION_ENFORCEMENT_REVIEW"
];

const EXECUTION_TYPES: ProcedureType[] = [
  "ENFORCEMENT",
  "ENFORCEMENT_OBJECTION",
  "ADMIN_NON_LITIGATION_ENFORCEMENT",
  "CRIMINAL_ENFORCEMENT"
];

function toInputDate(d: Date | null | undefined) {
  return d ? new Date(d).toISOString().split("T")[0] : "";
}

function procedureJudgeLabel(type: ProcedureType) {
  if (ARBITRATION_TYPES.includes(type)) return "首席仲裁员";
  if (EXECUTION_TYPES.includes(type)) return "执行法官";
  return "主审法官";
}

function normalizePartyTypeForForm(partyType: PartyType): PartyType {
  return partyType === "ORGANIZATION" ? "OTHER_ORG" : partyType;
}

function normalizePartyRoleForForm(role: PartyRole): PartyRole {
  return PARTY_ROLE_OPTIONS.includes(role) ? role : "OPPOSING_PARTY";
}

function normalizeStandingForUi(standing: LitigationStanding): LitigationStanding {
  if (standing === "JOINT_PLAINTIFF") return "PLAINTIFF";
  if (standing === "JOINT_DEFENDANT") return "DEFENDANT";
  return standing;
}

function standingOrder(type: ProcedureType, rows: ProcedurePartyRow[]) {
  const base = procedureToStandingOptions(type, "ours");
  const required = REQUIRED_STANDINGS_BY_PROCEDURE[type] ?? [];
  const assigned = rows.map((row) => normalizeStandingForUi(row.standing));
  return [...new Set([...required, ...base, ...assigned])];
}

// 仅回填本程序已登记的地位，避免编辑电话等无关字段时替当事人指定诉讼地位。
function buildInitialProcedureParties(procedure: ProcedureMeta) {
  return procedure.procedureParties.map(row => ({
    partyId: row.partyId,
    standing: normalizeStandingForUi(row.standing)
  }));
}

function partyToEditDraft(party: PartyLite): PartyEditDraft {
  return {
    partyId: party.id,
    name: party.name ?? "",
    role: normalizePartyRoleForForm(party.role),
    partyType: normalizePartyTypeForForm(party.partyType),
    idType: party.idType || "ID_CARD",
    idNumber: party.idNumber ?? "",
    enterpriseSocialCode: party.enterpriseSocialCode ?? "",
    legalRep: party.legalRep ?? "",
    contactName: party.contactName ?? "",
    phone: party.phone ?? "",
    address: party.address ?? ""
  };
}

function initialNewPartyForm(partyStandingOptions: LitigationStanding[]) {
  return {
    existingPartyId: null as string | null,
    name: "",
    role: "OPPOSING_PARTY" as PartyRole,
    partyType: "NATURAL_PERSON" as PartyType,
    idType: "ID_CARD",
    idNumber: "",
    enterpriseSocialCode: "",
    standings: partyStandingOptions.slice(0, 1)
  };
}

function toProcedureForm(procedure: ProcedureMeta | null | undefined) {
  return {
    jurisdiction: procedure?.jurisdiction ?? "",
    handlingAgency: procedure?.handlingAgency ?? "",
    caseNumber: procedure?.caseNumber ?? "",
    presidingJudge: procedure?.presidingJudge ?? "",
    presidingJudgeContact: procedure?.presidingJudgeContact ?? "",
    judgeAssistant: procedure?.judgeAssistant ?? "",
    judgeAssistantContact: procedure?.judgeAssistantContact ?? "",
    ourStanding: (procedure?.ourStanding ?? "") as LitigationStanding | "",
    acceptedAt: toInputDate(procedure?.acceptedAt),
    concludedAt: toInputDate(procedure?.concludedAt)
  };
}

export function TeamEditorDialog({
  open,
  onOpenChange,
  matterId,
  matterMeta,
  customFieldDefs = [],
  customValues,
  currentProcedure,
  parties,
  currentOwnerId,
  currentMembers,
  userOptions,
  canEditMatterInfo,
  canManageTeam,
  canManageProcedure = false
}: Props) {
  const router = useRouter();
  const procedureStandingOptions = currentProcedure
    ? procedureToStandingOptions(currentProcedure.type, "ours")
    : [];
  const partyStandingOptions = currentProcedure
    ? standingOrder(currentProcedure.type, currentProcedure.procedureParties)
    : [];
  // 基本信息字段
  const [firmCaseNo, setFirmCaseNo] = useState("");
  const [intakeDate, setIntakeDate] = useState("");
  const [customDraft, setCustomDraft] = useState(customValues ?? {});
  const [title, setTitle] = useState(matterMeta.title);
  const [causeId, setCauseId] = useState<string>(matterMeta.causeId ?? "");
  const [causeFreeText, setCauseFreeText] = useState(matterMeta.causeFreeText ?? "");
  const [claimAmount, setClaimAmount] = useState<string>(
    matterMeta.claimAmount === null ? "" : String(matterMeta.claimAmount)
  );
  const [teamAccessRestricted, setTeamAccessRestricted] = useState(!!matterMeta.teamAccessRestricted);
  const [ourStanding, setOurStanding] = useState<LitigationStanding | "">(
    matterMeta.ourStanding ?? ""
  );

  // 团队字段
  const ownerId = currentOwnerId;
  const [coLeads, setCoLeads] = useState<string[]>(
    currentMembers.filter((m) => m.role === "CO_LEAD").map((m) => m.userId)
  );
  const [assistants, setAssistants] = useState<string[]>(
    currentMembers.filter((m) => m.role === "ASSISTANT").map((m) => m.userId)
  );
  const [procedureForm, setProcedureForm] = useState(() => toProcedureForm(currentProcedure));
  const [procedureParties, setProcedureParties] = useState(() =>
    currentProcedure
      ? buildInitialProcedureParties(currentProcedure)
      : []
  );
  const [partyEdits, setPartyEdits] = useState<Record<string, PartyEditDraft>>(() =>
    Object.fromEntries(parties.map((party) => [party.id, partyToEditDraft(party)]))
  );
  const [newPartyForm, setNewPartyForm] = useState(() => initialNewPartyForm(partyStandingOptions));
  const [newProcedureParties, setNewProcedureParties] = useState<NewProcedurePartyDraft[]>([]);
  const [showNewPartyForm, setShowNewPartyForm] = useState(false);

  const [isPending, startTransition] = useTransition();

  const initialized = useRef(false);
  useEffect(() => {
    if (!open) {
      initialized.current = false;
      return;
    }
    if (!initialized.current) {
      initialized.current = true;
      const nextPartyStandingOptions = currentProcedure
        ? standingOrder(currentProcedure.type, currentProcedure.procedureParties)
        : [];
      setCustomDraft(customValues ?? {});
      setFirmCaseNo("");
      setIntakeDate("");
      setTitle(matterMeta.title);
      setCauseId(matterMeta.causeId ?? "");
      setCauseFreeText(matterMeta.causeFreeText ?? "");
      setClaimAmount(matterMeta.claimAmount === null ? "" : String(matterMeta.claimAmount));
      setOurStanding(matterMeta.ourStanding ?? "");
      setTeamAccessRestricted(!!matterMeta.teamAccessRestricted);
      setCoLeads(currentMembers.filter((m) => m.role === "CO_LEAD").map((m) => m.userId));
      setAssistants(currentMembers.filter((m) => m.role === "ASSISTANT").map((m) => m.userId));
      setProcedureForm(toProcedureForm(currentProcedure));
      setProcedureParties(
        currentProcedure
          ? buildInitialProcedureParties(currentProcedure)
          : []
      );
      setPartyEdits(Object.fromEntries(parties.map((party) => [party.id, partyToEditDraft(party)])));
      setNewPartyForm(initialNewPartyForm(nextPartyStandingOptions));
      setNewProcedureParties([]);
      setShowNewPartyForm(false);
    }
  }, [open, matterMeta, currentOwnerId, currentMembers, currentProcedure, parties, customValues]);

  function toggle(list: string[], setList: (v: string[]) => void, id: string) {
    setList(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }

  const availableStandings = standingsByCategory[matterMeta.category];
  const procedureLabel = currentProcedure
    ? currentProcedure.customLabel ?? procedureTypeLabel[currentProcedure.type]
    : "";
  const judgeLabel = currentProcedure ? procedureJudgeLabel(currentProcedure.type) : "主审法官";
  // 字段联动：非诉 / 专项 / 顾问没有诉讼地位、管辖、案号、法官等诉讼字段
  const categoryKind = matterCategoryKind(matterMeta.category);
  const isLitigationMatter = categoryKind === "litigation";
  const isArbitrationProc = Boolean(currentProcedure && ["COMMERCIAL_ARBITRATION", "LABOR_ARBITRATION"].includes(currentProcedure.type));
  const isCriminalProc = Boolean(currentProcedure && ["INVESTIGATION", "PROSECUTION_REVIEW"].includes(currentProcedure.type));
  const assistantLabel = isArbitrationProc ? "仲裁秘书" : isCriminalProc ? "检察官助理" : "书记员";
  const procedureAgencyOptions = useMemo(
    () => agencyOptionsForProcedure(procedureForm.jurisdiction, currentProcedure?.type),
    [procedureForm.jurisdiction, currentProcedure?.type]
  );

  function setProcedureField<K extends keyof typeof procedureForm>(
    key: K,
    value: (typeof procedureForm)[K]
  ) {
    setProcedureForm((cur) => ({ ...cur, [key]: value }));
  }

  function handleJurisdictionChange(value: string) {
    setProcedureForm((cur) => ({
      ...cur,
      jurisdiction: value,
      handlingAgency:
        isNationalAgency(cur.handlingAgency) ||
        !isAgencyAllowedForProcedure(cur.handlingAgency, currentProcedure?.type)
          ? ""
          : cur.handlingAgency
    }));
  }

  function handleHandlingAgencyChange(value: string) {
    setProcedureForm((cur) => ({
      ...cur,
      handlingAgency: value,
      jurisdiction: isNationalAgency(value) ? "" : cur.jurisdiction
    }));
  }

  function toggleProcedureParty(partyId: string, standing: LitigationStanding, checked: boolean) {
    setProcedureParties((rows) => {
      const next = rows.filter((row) => !(row.partyId === partyId && row.standing === standing));
      return checked ? [...next, { partyId, standing }] : next;
    });
  }

  function hasProcedureStanding(partyId: string, standing: LitigationStanding) {
    return procedureParties.some((row) => row.partyId === partyId && row.standing === standing);
  }

  function setPartyEditValue<K extends keyof PartyEditDraft>(
    partyId: string,
    key: K,
    value: PartyEditDraft[K]
  ) {
    setPartyEdits((cur) => ({
      ...cur,
      [partyId]: {
        ...cur[partyId],
        [key]: value
      }
    }));
  }

  function setNewPartyFormValue<K extends keyof typeof newPartyForm>(
    key: K,
    value: (typeof newPartyForm)[K]
  ) {
    setNewPartyForm((cur) => ({ ...cur, [key]: value }));
  }

  function toggleNewPartyFormStanding(standing: LitigationStanding, checked: boolean) {
    setNewPartyForm((cur) => ({
      ...cur,
      standings: checked
        ? [...new Set([...cur.standings, standing])]
        : cur.standings.filter((s) => s !== standing)
    }));
  }

  function toggleNewDraftStanding(tempId: string, standing: LitigationStanding, checked: boolean) {
    setNewProcedureParties((rows) =>
      rows.map((row) =>
        row.tempId === tempId
          ? {
              ...row,
              standings: checked
                ? [...new Set([...row.standings, standing])]
                : row.standings.filter((s) => s !== standing)
            }
          : row
      )
    );
  }

  function handleNewPartyNameChange(name: string) {
    const matchedParty = parties.find((party) => party.name.trim() === name.trim());
    setNewPartyForm((cur) => {
      if (!matchedParty) return { ...cur, existingPartyId: null, name };
      return {
        ...cur,
        existingPartyId: matchedParty.id,
        name,
        role: normalizePartyRoleForForm(matchedParty.role),
        partyType: normalizePartyTypeForForm(matchedParty.partyType),
        idType: matchedParty.idType || "ID_CARD",
        idNumber: matchedParty.idNumber ?? "",
        enterpriseSocialCode: matchedParty.enterpriseSocialCode ?? ""
      };
    });
  }

  function addNewProcedureParty() {
    const name = newPartyForm.name.trim();
    if (!name) {
      toast.error("请填写当事人名称");
      return;
    }
    if (newPartyForm.standings.length === 0) {
      toast.error("请选择程序地位");
      return;
    }
    if (newPartyForm.partyType === "NATURAL_PERSON" && !newPartyForm.idNumber.trim()) {
      toast.error("请填写证件号");
      return;
    }
    const newIdError =
      newPartyForm.partyType === "NATURAL_PERSON"
        ? personIdError(newPartyForm.idType, newPartyForm.idNumber)
        : personIdError("USCC", newPartyForm.enterpriseSocialCode);
    if (newIdError) {
      toast.error(newIdError);
      return;
    }
    if (newPartyForm.partyType !== "NATURAL_PERSON" && !newPartyForm.enterpriseSocialCode.trim()) {
      toast.error("请填写统一社会信用代码");
      return;
    }
    setNewProcedureParties((rows) => [
      ...rows,
      {
        tempId: `new-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        existingPartyId: newPartyForm.existingPartyId,
        name,
        role: newPartyForm.role,
        partyType: newPartyForm.partyType,
        idType: newPartyForm.partyType === "NATURAL_PERSON" ? newPartyForm.idType : "",
        idNumber: newPartyForm.idNumber.trim(),
        enterpriseSocialCode: newPartyForm.enterpriseSocialCode.trim(),
        standings: newPartyForm.standings
      }
    ]);
    setNewPartyForm((cur) => ({
      ...cur,
      existingPartyId: null,
      name: "",
      idNumber: "",
      enterpriseSocialCode: ""
    }));
    setShowNewPartyForm(false);
  }

  function handleSave() {
    startTransition(async () => {
      try {
        const changes: Parameters<typeof saveMatterDetails>[0] = {};
        if (canEditMatterInfo) {
          if (!title.trim()) {
            toast.error("案件名称不能为空");
            return;
          }
          const parsedAmount = claimAmount.trim() === "" ? null : Number(claimAmount);
          if (parsedAmount !== null && (!Number.isFinite(parsedAmount) || parsedAmount < 0)) {
            toast.error("标的额格式有误");
            return;
          }

          const customChanged = customFieldDefs.some(d => (customDraft[d.key] ?? "") !== (customValues?.[d.key] ?? ""));
          if (customChanged || firmCaseNo.trim() || intakeDate || title !== matterMeta.title ||
            causeId !== (matterMeta.causeId ?? "") || causeFreeText !== (matterMeta.causeFreeText ?? "") ||
            parsedAmount !== matterMeta.claimAmount || ourStanding !== (matterMeta.ourStanding ?? "") ||
            teamAccessRestricted !== !!matterMeta.teamAccessRestricted) {
            changes.basic = {
              id: matterId,
              customValues: customChanged ? customDraft : undefined,
              firmCaseNo: firmCaseNo.trim() || undefined,
              intakeDate: intakeDate ? new Date(intakeDate + "T00:00:00+08:00") : undefined,
              title,
              causeId: causeId || "",
              causeFreeText: causeFreeText || "",
              claimAmount: parsedAmount,
              ourStanding: ourStanding || null,
              teamAccessRestricted
            };
          }
        }

        const changedMembers = (role: string, ids: string[]) => {
          const previous = currentMembers.filter(m => m.role === role);
          return previous.length !== ids.length || previous.some(m => !ids.includes(m.userId));
        };
        if (canManageTeam && (changedMembers("CO_LEAD", coLeads) || changedMembers("ASSISTANT", assistants))) {
          changes.team = { matterId, ownerId, coLeadIds: coLeads, assistantIds: assistants };
        }

        if (currentProcedure && canManageProcedure) {
          const changedParties = parties.flatMap(party => {
            const draft = partyEdits[party.id];
            if (!draft || party.id.startsWith("client:")) return [];
            const original = partyToEditDraft(party);
            return (Object.keys(original) as (keyof PartyEditDraft)[]).some(key => original[key] !== draft[key]) ? [draft] : [];
          });
          const initial = toProcedureForm(currentProcedure);
          const procedureChanged = (Object.keys(initial) as (keyof typeof initial)[]).some(key => initial[key] !== procedureForm[key]);
          const standingsChanged = JSON.stringify(procedureParties) !== JSON.stringify(buildInitialProcedureParties(currentProcedure));
          for (const party of changedParties) {
            if (party.partyType !== "NATURAL_PERSON") continue;
            const idError = personIdError(party.idType, party.idNumber);
            if (idError) {
              toast.error(`当事人「${party.name || "未命名"}」：${idError}`);
              return;
            }
          }
          if (newProcedureParties.some((party) => party.standings.length === 0)) {
            toast.error("新增当事人需至少选择一个程序地位");
            return;
          }
          if (!isAgencyAllowedForProcedure(procedureForm.handlingAgency, currentProcedure.type)) {
            toast.error("商事仲裁程序不能选择法院作为管辖机构", {
              description: "撤裁、强制执行、不予执行审查等后续程序仍可选择法院。"
            });
            return;
          }
          if (procedureChanged || standingsChanged || changedParties.length || newProcedureParties.length) {
            changes.procedure = {
              procedureId: currentProcedure.id,
              jurisdiction: procedureForm.jurisdiction,
              handlingAgency: procedureForm.handlingAgency,
              caseNumber: procedureForm.caseNumber,
              presidingJudge: procedureForm.presidingJudge,
              presidingJudgeContact: procedureForm.presidingJudgeContact,
              judgeAssistant: procedureForm.judgeAssistant,
              judgeAssistantContact: procedureForm.judgeAssistantContact,
              ourStanding: procedureForm.ourStanding || null,
              acceptedAt: procedureForm.acceptedAt || null,
              concludedAt: procedureForm.concludedAt || null,
              procedureParties: standingsChanged || newProcedureParties.length ? procedureParties : undefined,
              updatedParties: changedParties
                .map((party) => ({
                  partyId: party.partyId,
                  name: party.name,
                  role: party.role,
                  partyType: party.partyType,
                  idType: party.partyType === "NATURAL_PERSON" ? party.idType : null,
                  idNumber: party.idNumber,
                  enterpriseSocialCode: party.enterpriseSocialCode,
                  legalRep: party.legalRep,
                  contactName: party.contactName,
                  phone: party.phone,
                  address: party.address
                })),
              newProcedureParties: newProcedureParties.map(
                ({ existingPartyId, name, role, partyType, idType, idNumber, enterpriseSocialCode, standings }) => ({
                  existingPartyId,
                  name,
                  role,
                  partyType,
                  idType,
                  idNumber,
                  enterpriseSocialCode,
                  standings
                })
              )
            };
          }
        }

        if (!Object.keys(changes).length) {
          onOpenChange(false);
          return;
        }
        await saveMatterDetails(changes);
        toast.success("案件信息已更新");
        onOpenChange(false);
        router.refresh();
      } catch (err) {
        toast.error("更新失败", {
          description: actionErrorMessage(err)
        });
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[86vh] w-[92vw] max-w-[720px] flex-col gap-0 overflow-hidden bg-[#EEF1F0] p-0">
        <DialogHeader className="border-b border-border bg-card px-5 py-4">
          <DialogTitle>编辑案件信息</DialogTitle>
          <DialogDescription className="text-xs">
            所案号和收案日仅可补录。客户及对方可在下方程序当事人中补充。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[calc(86vh-128px)] space-y-4 overflow-y-auto bg-[#EEF1F0] px-5 py-4">
          {/* 编号与日期仅补缺 */}
          <section className="grid grid-cols-2 gap-2 rounded-md border border-border bg-[#F4F6F5] px-3 py-2 text-xs shadow-[inset_0_1px_1px_rgba(15,23,42,0.03)]">
            <label>所案号
              {!matterMeta.firmCaseNo?.trim() && canEditMatterInfo
                ? <Input value={firmCaseNo} maxLength={100} onChange={e => setFirmCaseNo(e.target.value)} />
                : <span className="block">{matterMeta.firmCaseNo || "—"}</span>}
            </label>
            <label>收案日
              {!matterMeta.intakeDate && canEditMatterInfo
                ? <Input type="date" value={intakeDate} onChange={e => setIntakeDate(e.target.value)} />
                : <span className="block">{matterMeta.intakeDate ? formatDate(matterMeta.intakeDate) : "—"}</span>}
            </label>
            <div>
              <div className="text-[10px] text-muted-foreground">类别</div>
              <div>{matterCategoryLabel[matterMeta.category]}</div>
            </div>
          </section>

          {canEditMatterInfo && (
            <section className={formSectionClass}>
              <SectionTitle>案件基础信息</SectionTitle>

              <div className="space-y-1.5">
                <Label className={formLabelClass}>案件名称</Label>
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="案件名称（保存时自动去除空格）"
                  className={formControlClass}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {isLitigationMatter && <div className="space-y-1.5">
                  <Label className={formLabelClass}>{matterMeta.category === "CRIMINAL" ? "涉嫌罪名" : "案由"}</Label>
                  <CauseCombobox
                    category={matterMeta.category}
                    procedureType={currentProcedure?.type}
                    value={causeId}
                    onChange={(id) => setCauseId(id)}
                    triggerClassName={formControlClass}
                  />
                </div>}
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>自由文本案由（不在标准库时填）</Label>
                  <Input
                    value={causeFreeText}
                    onChange={(e) => setCauseFreeText(e.target.value)}
                    className={formControlClass}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {matterMeta.category !== "CRIMINAL" && categoryKind !== "counsel" ? (
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>{isLitigationMatter ? "标的额（元）" : "项目金额（元）"}</Label>
                  <Input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    value={claimAmount}
                    onChange={(e) => setClaimAmount(e.target.value)}
                    placeholder="非金钱标的留空"
                    className={cn(formControlClass, "font-mono")}
                  />
                </div>
                ) : null}
                {isLitigationMatter ? (
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>我方诉讼地位</Label>
                  <Select
                    value={ourStanding || ""}
                    onValueChange={(v) => setOurStanding(v as LitigationStanding | "")}
                  >
                    <SelectTrigger className={formControlClass}>
                      <SelectValue placeholder="选择地位" />
                    </SelectTrigger>
                    <SelectContent>
                      {availableStandings.map((s) => (
                        <SelectItem key={s} value={s}>
                          {litigationStandingLabel[s]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                ) : null}
              </div>

              <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={teamAccessRestricted}
                  onChange={(e) => setTeamAccessRestricted(e.target.checked)}
                />
                <span>
                  <span className="font-medium">受限事项</span>
                  <span className="ml-1 text-muted-foreground">
                    勾选后本案不进入律师团队汇总视图（团队负责人与额外查看人不再自动可见）；个人直接授权不受影响。
                  </span>
                </span>
              </label>
            </section>
          )}

          {currentProcedure && canManageProcedure && (
            <section className={formSectionClass}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <SectionTitle>当前程序信息</SectionTitle>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {procedureLabel}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {isLitigationMatter ? (<>
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>管辖地（省/市/区县）</Label>
                  <JurisdictionSelect
                    value={procedureForm.jurisdiction}
                    onChange={handleJurisdictionChange}
                    triggerClassName={formControlClass}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>{isArbitrationProc ? "仲裁机构" : isCriminalProc ? "办案机关" : "管辖机构"}</Label>
                  <Input
                    list={`matter-info-agency-${currentProcedure.id}`}
                    value={procedureForm.handlingAgency}
                    onChange={(e) => handleHandlingAgencyChange(e.target.value)}
                    placeholder="如：最高人民法院 / 广州市天河区人民法院"
                    className={formControlClass}
                  />
                  <datalist id={`matter-info-agency-${currentProcedure.id}`}>
                    {procedureAgencyOptions.map((a) => (
                      <option key={a} value={a} />
                    ))}
                  </datalist>
                </div>
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>案号</Label>
                  <Input
                    value={procedureForm.caseNumber}
                    onChange={(e) => setProcedureField("caseNumber", e.target.value)}
                    className={cn(formControlClass, "font-mono")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>我方程序地位</Label>
                  <Select
                    value={procedureForm.ourStanding || ""}
                    onValueChange={(v) => setProcedureField("ourStanding", v as LitigationStanding | "")}
                  >
                    <SelectTrigger className={formControlClass}>
                      <SelectValue placeholder="选择地位" />
                    </SelectTrigger>
                    <SelectContent>
                      {procedureStandingOptions.map((s) => (
                        <SelectItem key={s} value={s}>
                          {litigationStandingLabel[s]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>{judgeLabel}</Label>
                  <CourtContactInput
                    label={judgeLabel}
                    value={procedureForm.presidingJudge}
                    onChange={name => setProcedureField("presidingJudge", name)}
                    onPick={(name, phone) => setProcedureForm(cur => ({ ...cur, presidingJudge: name, presidingJudgeContact: phone }))}
                    className={formControlClass}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>{judgeLabel}联系方式</Label>
                  <Input
                    value={procedureForm.presidingJudgeContact}
                    onChange={(e) => setProcedureField("presidingJudgeContact", e.target.value)}
                    className={cn(formControlClass, "font-mono")}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>{assistantLabel}</Label>
                  <CourtContactInput
                    label={assistantLabel}
                    value={procedureForm.judgeAssistant}
                    onChange={name => setProcedureField("judgeAssistant", name)}
                    onPick={(name, phone) => setProcedureForm(cur => ({ ...cur, judgeAssistant: name, judgeAssistantContact: phone }))}
                    className={formControlClass}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>{assistantLabel}联系方式</Label>
                  <Input
                    value={procedureForm.judgeAssistantContact}
                    onChange={(e) => setProcedureField("judgeAssistantContact", e.target.value)}
                    className={cn(formControlClass, "font-mono")}
                  />
                </div>
                </>) : null}
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>{isLitigationMatter ? (isArbitrationProc ? "受理时间" : "立案时间") : "开始时间"}</Label>
                  <Input
                    type="date"
                    value={procedureForm.acceptedAt}
                    onChange={(e) => setProcedureField("acceptedAt", e.target.value)}
                    className={formControlClass}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className={formLabelClass}>{isLitigationMatter ? "裁决 / 结案时间" : "完成时间"}</Label>
                  <Input
                    type="date"
                    value={procedureForm.concludedAt}
                    onChange={(e) => setProcedureField("concludedAt", e.target.value)}
                    className={formControlClass}
                  />
                </div>
              </div>
            </section>
          )}

          {currentProcedure && canManageProcedure && (
            <section className={formSectionClass}>
              <div className="flex items-center justify-between gap-3">
                <SectionTitle>当前程序当事人</SectionTitle>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setShowNewPartyForm((visible) => !visible)}
                  className="h-7 gap-1.5 px-2 text-xs"
                >
                  {showNewPartyForm ? (
                    <X className="h-3.5 w-3.5" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  {showNewPartyForm ? "收起" : "添加"}
                </Button>
              </div>

              {parties.length === 0 ? (
                <div className={cn(nestedPanelClass, "px-3 py-2 text-xs text-muted-foreground")}>
                  暂无案件当事人
                </div>
              ) : (
                <div className={cn(nestedPanelClass, "max-h-[440px] overflow-y-auto")}>
                  {parties.map((party) => {
                    const draft = partyEdits[party.id] ?? partyToEditDraft(party);
                    const isOrg = draft.partyType !== "NATURAL_PERSON";
                    return (
                      <div key={party.id} className="space-y-2 border-t border-[#DDE3E0] p-2.5 first:border-t-0">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="min-w-0 truncate text-xs font-medium" title={draft.name}>
                            {draft.name || "—"}
                          </span>
                          {party.standing && (
                            <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                              {litigationStandingLabel[normalizeStandingForUi(party.standing)]}
                            </span>
                          )}
                          {party.role === "CLIENT_PARTY" && (
                            <span className="shrink-0 rounded border border-primary/20 bg-primary/10 px-1 py-0 text-[10px] font-medium leading-4 text-primary">
                              客户
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-2">
                          {partyStandingOptions.map((standing) => (
                            <label
                              key={`${party.id}-${standing}`}
                              className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
                            >
                              <Checkbox
                                checked={hasProcedureStanding(party.id, standing)}
                                onCheckedChange={(checked) =>
                                  toggleProcedureParty(party.id, standing, checked === true)
                                }
                              />
                              <span>{litigationStandingLabel[standing]}</span>
                            </label>
                          ))}
                        </div>
                        <div className="rounded-md border border-[#DDE3E0] bg-[#F7F9F8] p-2">
                          <div className="mb-2 text-[11px] font-medium text-muted-foreground">
                            主体基础信息
                          </div>
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div className="space-y-1.5">
                              <Label className={formLabelClass}>{isOrg ? "单位 / 组织名称" : "姓名"}</Label>
                              {isOrg ? (
                                <EnterpriseNameInput
                                  value={draft.name}
                                  onChange={(name) => setPartyEditValue(party.id, "name", name)}
                                  onPick={(pick) => {
                                    setPartyEditValue(party.id, "name", pick.name);
                                    setPartyEditValue(party.id, "enterpriseSocialCode", pick.creditCode);
                                    if (pick.legalRep) setPartyEditValue(party.id, "legalRep", pick.legalRep);
                                    if (pick.address) setPartyEditValue(party.id, "address", pick.address);
                                  }}
                                  className={formControlClass}
                                />
                              ) : (
                                <Input
                                  value={draft.name}
                                  onChange={(e) => setPartyEditValue(party.id, "name", e.target.value)}
                                  className={formControlClass}
                                />
                              )}
                            </div>
                            <div className="space-y-1.5">
                              <Label className={formLabelClass}>当事人角色</Label>
                              <Select
                                value={draft.role}
                                onValueChange={(v) => setPartyEditValue(party.id, "role", v as PartyRole)}
                              >
                                <SelectTrigger className={formControlClass}>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {PARTY_ROLE_OPTIONS.map((role) => (
                                    <SelectItem key={role} value={role}>
                                      {PARTY_ROLE_LABEL[role]}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            <div className="space-y-1.5">
                              <Label className={formLabelClass}>主体类型</Label>
                              <Select
                                value={draft.partyType}
                                onValueChange={(v) => setPartyEditValue(party.id, "partyType", v as PartyType)}
                              >
                                <SelectTrigger className={formControlClass}>
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {PARTY_TYPE_OPTIONS.map((partyType) => (
                                    <SelectItem key={partyType} value={partyType}>
                                      {partyTypeLabel[partyType]}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>
                            {!isOrg && (
                              <div className="space-y-1.5">
                                <Label className={formLabelClass}>证件类型</Label>
                                <Select
                                  value={draft.idType || "ID_CARD"}
                                  onValueChange={(v) => {
                                    setPartyEditValue(party.id, "idType", v);
                                    setPartyEditValue(party.id, "idNumber", sanitizePersonIdInput(v, draft.idNumber));
                                  }}
                                >
                                  <SelectTrigger className={formControlClass}>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {PERSON_ID_TYPES.map((t) => (
                                      <SelectItem key={t} value={t}>
                                        {clientIdTypeLabel[t]}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            )}
                            <div className="space-y-1.5">
                              <Label className={formLabelClass}>
                                {isOrg ? "统一社会信用代码" : "证件号码"}
                                {!isOrg && (draft.idType || "ID_CARD") === "ID_CARD" ? (
                                  <span className="ml-1 font-normal text-muted-foreground">（{draft.idNumber.length}/18）</span>
                                ) : null}
                              </Label>
                              <Input
                                className={cn(formControlClass, "font-mono")}
                                inputMode={!isOrg && (draft.idType || "ID_CARD") === "ID_CARD" ? "numeric" : undefined}
                                placeholder={isOrg ? "18 位信用代码" : (draft.idType || "ID_CARD") === "ID_CARD" ? "18 位，仅数字或 X" : "证件号码"}
                                value={isOrg ? draft.enterpriseSocialCode : draft.idNumber}
                                onChange={(e) =>
                                  isOrg
                                    ? setPartyEditValue(party.id, "enterpriseSocialCode", e.target.value.toUpperCase().replace(/\s+/g, "").slice(0, 18))
                                    : setPartyEditValue(party.id, "idNumber", sanitizePersonIdInput(draft.idType, e.target.value))
                                }
                              />
                              {(() => {
                                const err = isOrg ? personIdError("USCC", draft.enterpriseSocialCode) : personIdError(draft.idType, draft.idNumber);
                                return err ? <p className="text-[11px] text-[var(--amber,#b7791f)]">{err}</p> : null;
                              })()}
                            </div>
                            {isOrg && (
                              <div className="space-y-1.5">
                                <Label className={formLabelClass}>{draft.partyType === "COMPANY" ? "法定代表人" : "法定代表人 / 负责人"}</Label>
                                <Input
                                  value={draft.legalRep}
                                  onChange={(e) => setPartyEditValue(party.id, "legalRep", e.target.value)}
                                  className={formControlClass}
                                />
                              </div>
                            )}
                            <div className="space-y-1.5">
                              <Label className={formLabelClass}>{isOrg ? "经办联系人" : "联系人"}</Label>
                              <Input
                                value={draft.contactName}
                                onChange={(e) => setPartyEditValue(party.id, "contactName", e.target.value)}
                                className={formControlClass}
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label className={formLabelClass}>联系方式</Label>
                              <Input
                                className={cn(formControlClass, "font-mono")}
                                value={draft.phone}
                                onChange={(e) => setPartyEditValue(party.id, "phone", e.target.value)}
                              />
                            </div>
                            <div className="space-y-1.5 sm:col-span-2">
                              <Label className={formLabelClass}>地址</Label>
                              <Input
                                value={draft.address}
                                onChange={(e) => setPartyEditValue(party.id, "address", e.target.value)}
                                className={formControlClass}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {newProcedureParties.length > 0 && (
                <div className={nestedPanelClass}>
                  {newProcedureParties.map((party) => (
                    <div key={party.tempId} className="border-t border-[#DDE3E0] p-2 first:border-t-0">
                      <div className="mb-2 flex min-w-0 items-center gap-2">
                        <span className="min-w-0 truncate text-xs font-medium" title={party.name}>
                          {party.name}
                        </span>
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {PARTY_ROLE_LABEL[party.role]} · {partyTypeLabel[party.partyType]}
                        </span>
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          {party.partyType === "NATURAL_PERSON"
                            ? party.idNumber
                            : party.enterpriseSocialCode}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setNewProcedureParties((rows) =>
                              rows.filter((row) => row.tempId !== party.tempId)
                            )
                          }
                          className="ml-auto rounded p-0.5 text-muted-foreground hover:text-destructive"
                          title="移除"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-2">
                        {partyStandingOptions.map((standing) => (
                          <label
                            key={`${party.tempId}-${standing}`}
                            className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
                          >
                            <Checkbox
                              checked={party.standings.includes(standing)}
                              onCheckedChange={(checked) =>
                                toggleNewDraftStanding(party.tempId, standing, checked === true)
                              }
                            />
                            <span>{litigationStandingLabel[standing]}</span>
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {showNewPartyForm && (
                <div className="rounded-md border border-dashed border-[#B4BFB9] bg-[#F7F9F8] p-2">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1.2fr)_110px_110px_130px_minmax(0,1fr)_auto]">
                    <Input
                      list={`matter-editor-new-party-${currentProcedure.id}`}
                      value={newPartyForm.name}
                      onChange={(e) => handleNewPartyNameChange(e.target.value)}
                      placeholder="新增当事人名称"
                      className={cn(formControlClass, "h-8 text-xs")}
                    />
                    <datalist id={`matter-editor-new-party-${currentProcedure.id}`}>
                      {parties.map((party) => (
                        <option key={party.id} value={party.name} />
                      ))}
                    </datalist>
                    <Select
                      value={newPartyForm.role}
                      onValueChange={(v) => setNewPartyFormValue("role", v as PartyRole)}
                    >
                      <SelectTrigger className={cn(formControlClass, "h-8 text-xs")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PARTY_ROLE_OPTIONS.map((role) => (
                          <SelectItem key={role} value={role}>
                            {PARTY_ROLE_LABEL[role]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={newPartyForm.partyType}
                      onValueChange={(v) => setNewPartyFormValue("partyType", v as PartyType)}
                    >
                      <SelectTrigger className={cn(formControlClass, "h-8 text-xs")}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PARTY_TYPE_OPTIONS.map((partyType) => (
                          <SelectItem key={partyType} value={partyType}>
                            {partyTypeLabel[partyType]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {newPartyForm.partyType === "NATURAL_PERSON" ? (
                      <Select
                        value={newPartyForm.idType}
                        onValueChange={(v) =>
                          setNewPartyForm((cur) => ({ ...cur, idType: v, idNumber: sanitizePersonIdInput(v, cur.idNumber) }))
                        }
                      >
                        <SelectTrigger className={cn(formControlClass, "h-8 text-xs")} aria-label="证件类型">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {PERSON_ID_TYPES.map((t) => (
                            <SelectItem key={t} value={t}>
                              {clientIdTypeLabel[t]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <div className="hidden sm:block" />
                    )}
                    <Input
                      value={
                        newPartyForm.partyType === "NATURAL_PERSON"
                          ? newPartyForm.idNumber
                          : newPartyForm.enterpriseSocialCode
                      }
                      onChange={(e) =>
                        newPartyForm.partyType === "NATURAL_PERSON"
                          ? setNewPartyFormValue("idNumber", sanitizePersonIdInput(newPartyForm.idType, e.target.value))
                          : setNewPartyFormValue("enterpriseSocialCode", e.target.value.toUpperCase().replace(/\s+/g, "").slice(0, 18))
                      }
                      placeholder={
                        newPartyForm.partyType === "NATURAL_PERSON"
                          ? newPartyForm.idType === "ID_CARD" ? "18 位，仅数字或 X" : "证件号码"
                          : "统一社会信用代码"
                      }
                      className={cn(formControlClass, "h-8 text-xs")}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={addNewProcedureParty}
                      className="h-8 px-2 text-xs"
                    >
                      确认添加
                    </Button>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-2">
                    {partyStandingOptions.map((standing) => (
                      <label
                        key={`new-form-${standing}`}
                        className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
                      >
                        <Checkbox
                          checked={newPartyForm.standings.includes(standing)}
                          onCheckedChange={(checked) =>
                            toggleNewPartyFormStanding(standing, checked === true)
                          }
                        />
                        <span>{litigationStandingLabel[standing]}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* 团队 */}
          {canManageTeam && (
            <section className={formSectionClass}>
              <SectionTitle>承办团队</SectionTitle>

              <div className="space-y-1.5">
                <span className={formLabelClass}>主办律师</span>
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <strong>{userOptions.find(u => u.id === ownerId)?.name ?? "当前主办律师"}</strong>
                  <a className="link text-xs" href="/schedule#handover">更换主办请前往日程办理交接</a>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className={formLabelClass}>协办律师（可多选）</Label>
                <ColleaguePicker people={userOptions.filter((u) => u.id !== ownerId)} selected={coLeads} onChange={(ids) => { setCoLeads(ids); setAssistants((current) => current.filter((id) => !ids.includes(id))); }} />
              </div>

              <div className="space-y-1.5">
                <Label className={formLabelClass}>助理（可多选）</Label>
                <div className="grid grid-cols-1 gap-2 rounded-md border border-[#DDE3E0] bg-white p-2.5 sm:grid-cols-2">
                  {userOptions
                    .filter((u) => u.id !== ownerId && !coLeads.includes(u.id) && (u.active !== false || assistants.includes(u.id)))
                    .map((u) => (
                      <label
                        key={u.id}
                        className="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <Checkbox
                          checked={assistants.includes(u.id)}
                          onCheckedChange={() => toggle(assistants, setAssistants, u.id)}
                        />
                        <span>{u.name}</span>
                      </label>
                    ))}
                </div>
              </div>
            </section>
          )}
          {canEditMatterInfo && customFieldDefs.length > 0 && (
            <CustomFieldInputs defs={customFieldDefs} draft={customDraft}
              set={(key, value) => setCustomDraft(prev => ({ ...prev, [key]: value }))} />
          )}
        </div>

        <DialogFooter className="border-t border-border bg-card px-5 py-3">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isPending}>
            取消
          </Button>
          <Button onClick={handleSave} disabled={isPending}>
            {isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
