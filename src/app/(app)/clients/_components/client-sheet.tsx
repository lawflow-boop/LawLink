"use client";

import { useEffect, useState, useTransition } from "react";
import { useForm, useFieldArray, useWatch } from "react-hook-form";
import type { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { toast } from "sonner";
import { Plus, X, Loader2, Trash2, Star, Sparkles, Search } from "lucide-react";
import type { Client, Contact } from "@prisma/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter
} from "@/components/ui/sheet";
import { PERSON_ID_TYPES, clientIdTypeLabel, personIdError, sanitizePersonIdInput } from "@/lib/clients/person-id";
import { clientCreateSchema, type ClientCreateInput } from "@/server/clients/schemas";
import { checkClientDuplicate } from "@/server/clients/dedup";
import { createClient, updateClient } from "@/server/clients/actions";
import {
  cooperationStatusLabel,
  COOPERATION_STATUS_OPTIONS,
  genderLabel,
  GENDER_OPTIONS
} from "@/lib/enums";
import {
  searchEnterpriseCandidates,
  getEnterpriseDetail,
  type EnterpriseSearchItem
} from "@/server/yuandian/enterprise";
import { cn } from "@/lib/utils";
import { readFormPath } from "@/lib/form-path";
import { actionErrorMessage } from "@/lib/action-error";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingClient: (Client & { contacts?: Contact[] }) | null;
};

const emptyDefaults: ClientCreateInput = {
  name: "",
  type: "INDIVIDUAL",
  idType: "ID_CARD",
  idNumber: "",
  address: "",
  legalRep: "",
  formerNames: [],
  phone: "",
  email: "",
  source: "",
  cooperationStatus: "SIGNED",
  industry: "",
  gender: "",
  ethnicity: "",
  tags: [],
  notes: "",
  contacts: []
};

export function ClientSheet({ open, onOpenChange, editingClient }: Props) {
  const [isPending, startTransition] = useTransition();
  const isEdit = !!editingClient;

  const {
    register,
    control,
    handleSubmit,
    getValues,
    setValue,
    reset,
    formState: { errors }
  } = useForm<z.input<typeof clientCreateSchema>, unknown, ClientCreateInput>({
    resolver: zodResolver(clientCreateSchema),
    defaultValues: emptyDefaults
  });

  const { fields, append, remove } = useFieldArray({ control, name: "contacts" });
  const watchedValues = useWatch({ control });
  const watch = <T = any,>(path: string) => readFormPath<T>(watchedValues, path);
  const watchedType = watch<ClientCreateInput["type"]>("type");
  const personIdType = watch<ClientCreateInput["idType"]>("idType") || (watchedType === "INDIVIDUAL" ? "ID_CARD" : "USCC");
  const watchedIdNumber = watch<string | undefined>("idNumber") ?? "";
  const watchedTags = watch<string[]>("tags");
  const watchedFormerNames = watch<string[]>("formerNames") ?? [];
  const [formerNameDraft, setFormerNameDraft] = useState("");

  const name = (watch<string>("name") ?? "").trim();
  const identity = watchedIdNumber.trim();
  const editingId = editingClient?.id;
  const [check,setCheck] = useState<{key:string;result:Awaited<ReturnType<typeof checkClientDuplicate>>|null}>();
  const key = JSON.stringify([editingId,name,personIdType,identity]);
  const current = check?.key === key ? check.result : undefined;
  const duplicate = current?.idNumberDuplicate;
  const blocked = !!duplicate || !!current?.unavailable;
  useEffect(()=>{
    if (!open || (!name && !identity)) return;
    let stale = false;
    const timer = setTimeout(async ()=>{
      try {
        const result = await checkClientDuplicate({ name, idType: personIdType, idNumber:identity, excludeId:editingId });
        if (!stale) setCheck({key,result});
      } catch {
        if (!stale) setCheck({key,result:null});
      }
    },350);
    return ()=>{ stale=true; clearTimeout(timer); };
  },[open,key,name,identity,personIdType,editingId]);

  // 当 editing 切换时重置表单
  useEffect(() => {
    if (!open) return;
    if (editingClient) {
      reset({
        name: editingClient.name,
        type: editingClient.type,
        idType: (editingClient as any).idType ?? (editingClient.type === "INDIVIDUAL" ? "ID_CARD" : "USCC"),
        // 列表/详情在服务端完成授权和解密，浏览器不能引用服务端密钥模块。
        idNumber: editingClient.idNumber ?? "",
        address: editingClient.address ?? "",
        legalRep: (editingClient as any).legalRep ?? "",
        formerNames: (editingClient as any).formerNames ?? [],
        phone: editingClient.phone ?? "",
        email: editingClient.email ?? "",
        source: editingClient.source ?? "",
        cooperationStatus: (editingClient as any).cooperationStatus ?? "SIGNED",
        industry: (editingClient as any).industry ?? "",
        gender: (editingClient as any).gender ?? "",
        ethnicity: (editingClient as any).ethnicity ?? "",
        tags: editingClient.tags,
        notes: editingClient.notes ?? "",
        contacts:
          editingClient.contacts && editingClient.contacts.length > 0
            ? editingClient.contacts.map((c) => ({
                contactId: c.id,
                name: c.name,
                title: c.title ?? "",
                phone: c.phone ?? "",
                email: c.email ?? "",
                wechat: c.wechat ?? "",
                isPrimary: c.isPrimary,
                notes: c.notes ?? ""
              }))
            : emptyDefaults.contacts
      });
    } else {
      reset(emptyDefaults);
    }
    setFormerNameDraft("");
  }, [editingClient, open, reset]);

  function onSubmit(values: ClientCreateInput) {
    if (blocked) return;
    startTransition(async () => {
      try {
        if (isEdit && editingClient) {
          const removedContactIds = (editingClient.contacts ?? []).filter(c =>
            !values.contacts.some(v => v.contactId === c.id)).map(c=>c.id);
          await updateClient({ id: editingClient.id, ...values, removedContactIds });
          toast.success("客户已更新");
        } else {
          await createClient(values);
          toast.success("客户已创建");
        }
        onOpenChange(false);
      } catch (err) {
        toast.error("保存失败", {
          description: err instanceof Error ? actionErrorMessage(err) : "请稍后重试"
        });
      }
    });
  }

  function addTag(tag: string) {
    const t = tag.trim();
    if (!t) return;
    const current = watchedTags || [];
    if (current.includes(t)) return;
    setValue("tags", [...current, t], { shouldDirty: true });
  }

  function removeTag(tag: string) {
    setValue("tags", (watchedTags || []).filter((t) => t !== tag), { shouldDirty: true });
  }

  // v0.27: AI 自动填信用代码（公司 / 组织路径）
  const [candidates, setCandidates] = useState<EnterpriseSearchItem[] | null>(null);
  const [aiSearching, startAiSearch] = useTransition();
  const [aiFilling, startAiFill] = useTransition();

  function handleAILookup() {
    const name = (getValues("name") || "").trim();
    if (!name) {
      toast.warning("请先填写客户名称再点击 AI 查找");
      return;
    }
    startAiSearch(async () => {
      try {
        const r = await searchEnterpriseCandidates(name);
        if (!r.configured) {
          toast.error("元典 API 未配置", {
            description: "请在 管理后台 → AI 与元典 中配置 API Key"
          });
          return;
        }
        if (r.items.length === 0) {
          toast.info("未找到候选企业", { description: "试试更完整的名称或简称" });
          return;
        }
        setCandidates(r.items);
      } catch (err) {
        toast.error("查找失败", {
          description: actionErrorMessage(err)
        });
      }
    });
  }

  function addFormerNames(raw: string) {
    const parts = raw
      .split(/[、，,;；/\n]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s !== (getValues("name") || "").trim());
    if (!parts.length) return;
    const merged = [...new Set([...(watchedFormerNames || []), ...parts])];
    setValue("formerNames", merged, { shouldDirty: true });
    setFormerNameDraft("");
  }

  function removeFormerName(target: string) {
    setValue("formerNames", (watchedFormerNames || []).filter((n) => n !== target), { shouldDirty: true });
  }

  function handlePickCandidate(item: EnterpriseSearchItem) {
    startAiFill(async () => {
      const prevName = (getValues("name") || "").trim();
      const initialFormer = [...new Set([...(getValues("formerNames") ?? []), ...(prevName && prevName !== item.name ? [prevName] : [])])].filter((n) => n.trim() && n !== item.name);
      if (initialFormer.length) setValue("formerNames", initialFormer, { shouldDirty: true });
      setValue("idNumber", item.creditCode, { shouldDirty: true, shouldValidate: true });
      setValue("name", item.name, { shouldDirty: true });
      setCandidates(null);
      try {
        const r = await getEnterpriseDetail(item.id);
        if (r.configured && r.info) {
          if (r.info.legalRep) setValue("legalRep", r.info.legalRep, { shouldDirty: true });
          if (r.info.address) setValue("address", r.info.address, { shouldDirty: true });
          if (r.info.formerNames?.length) {
            const merged = [...new Set([...(getValues("formerNames") ?? []), ...r.info.formerNames])].filter((n) => n.trim() && n !== item.name);
            if (merged.length) setValue("formerNames", merged, { shouldDirty: true });
          }
          toast.success(`已回填：${item.name}`);
        }
      } catch (err) {
        toast.warning("法代 / 地址自动填充失败，可手动补充", {
          description: actionErrorMessage(err)
        });
      }
    });
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
      >
        <SheetHeader className="border-b border-border bg-background px-6 py-4">
          <SheetTitle className="text-lg">
            {isEdit ? "编辑客户" : "新建客户"}
          </SheetTitle>
          <SheetDescription className="text-xs">
            客户主体信息 + 联系人，联系方式细节走联系人单独维护
          </SheetDescription>
        </SheetHeader>

        <form
          onSubmit={handleSubmit(onSubmit)}
          className="flex flex-1 flex-col overflow-hidden"
        >
          <div className="flex-1 overflow-y-auto px-6 py-5">
            {/* 基本信息 */}
            <Section title="基本信息">
              <Field label="客户名称" required error={errors.name?.message}>
                <Input
                  placeholder={
                    watchedType === "INDIVIDUAL" ? "张三" : "上海某某有限公司"
                  }
                  {...register("name")}
                />
              </Field>

              <Field label="类型" required>
                <Select
                  value={watchedType}
                  onValueChange={(v) => {
                    setValue("type", v as ClientCreateInput["type"], { shouldDirty: true });
                    // 证件类型随主体类型联动默认值（可手动改选护照/其他）
                    // 自然人不能使用信用代码，单位不能使用个人证件：跨类切换时重置
                    const nextType = v === "INDIVIDUAL" ? "ID_CARD" : "USCC";
                    const current = watch<ClientCreateInput["idType"]>("idType");
                    const currentIsPerson = !!current && current !== "USCC" && current !== "OTHER";
                    if (!current || (v === "INDIVIDUAL" ? current === "USCC" : currentIsPerson)) {
                      setValue("idType", nextType, { shouldDirty: true });
                    }
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="INDIVIDUAL">自然人</SelectItem>
                    <SelectItem value="COMPANY">公司</SelectItem>
                    <SelectItem value="ORGANIZATION">其他组织</SelectItem>
                  </SelectContent>
                </Select>
              </Field>

              <Field label="证件类型" required>
                <Select
                  value={personIdType}
                  onValueChange={(v) => {
                    // 切换主体会卸载旧的证件选项，忽略下拉框短暂的空值。
                    if (!v) return;
                    setValue("idType", v as NonNullable<ClientCreateInput["idType"]>, { shouldDirty: true });
                    if (watchedType === "INDIVIDUAL") setValue("idNumber", sanitizePersonIdInput(v, watch("idNumber") ?? ""), { shouldDirty: true });
                  }}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(watchedType === "INDIVIDUAL"
                      ? PERSON_ID_TYPES.map((t) => [t, clientIdTypeLabel[t]])
                      : [["USCC", "统一社会信用代码"], ["OTHER", "其他编号"]]
                    ).map(([v, label]) => (
                      <SelectItem key={v} value={v}>{label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field
                label={watchedType === "INDIVIDUAL" ? "证件号码" : "统一社会信用代码"}
                error={errors.idNumber?.message}
              >
                {watchedType === "INDIVIDUAL" ? (
                  <div className="space-y-1">
                    <Input
                      className="font-mono"
                      inputMode={personIdType === "ID_CARD" ? "numeric" : undefined}
                      placeholder={personIdType === "ID_CARD" ? "18 位，仅数字或 X" : "证件号码"}
                      value={watchedIdNumber}
                      onChange={(e) => setValue("idNumber", sanitizePersonIdInput(personIdType, e.target.value), { shouldDirty: true, shouldValidate: !!errors.idNumber })}
                    />
                    {watchedIdNumber && personIdError(personIdType, watchedIdNumber) ? (
                      <p className="text-[11px] text-[var(--amber,#b7791f)]">{personIdError(personIdType, watchedIdNumber)}</p>
                    ) : null}
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="flex gap-1">
                      <Input
                        className="flex-1 font-mono"
                        placeholder="18 位信用代码"
                        {...register("idNumber")}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleAILookup}
                        disabled={aiSearching || aiFilling}
                        className="h-9 shrink-0 gap-1"
                        title="按客户名称在元典搜索，自动回填信用代码 / 法代 / 注册地址"
                      >
                        {aiSearching ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="h-3 w-3" />
                        )}
                        AI 查找
                      </Button>
                    </div>
                    {candidates && candidates.length > 0 && (
                      <div className="rounded-md border border-border bg-muted/30 p-1.5">
                        <div className="mb-1 flex items-center gap-1 text-[10px] text-muted-foreground">
                          <Search className="h-3 w-3" />共 {candidates.length} 条候选，点击回填
                        </div>
                        <ul className="space-y-1">
                          {candidates.map((c) => (
                            <li key={c.id}>
                              <button
                                type="button"
                                onClick={() => handlePickCandidate(c)}
                                disabled={aiFilling}
                                className="w-full rounded border border-border bg-background px-2 py-1.5 text-left text-xs transition-colors hover:border-input hover:bg-muted hover:text-foreground disabled:opacity-50"
                              >
                                <div className="font-medium">{c.name}</div>
                                <div className="font-mono text-[10px] text-muted-foreground">
                                  {c.creditCode}
                                </div>
                              </button>
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          onClick={() => setCandidates(null)}
                          className="mt-1 w-full text-[10px] text-muted-foreground hover:text-foreground"
                        >
                          关闭
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </Field>

              {current === null || blocked || current?.nameDuplicates.length ? (
                <div role="status" className="col-span-2 space-y-1 rounded-md bg-[var(--bg-sunken)] p-3 text-sm">
                  {current === null ? "暂时未能查重，保存时会再次核验证件号码。" :
                   current?.unavailable ? "该证件号码已登记，档案已停用或不可查看。请联系管理员核对。" :
                   duplicate ? <>该证件号码已登记，请核对已有客户。
                    <a className="text-primary underline" target="_blank" rel="noreferrer" href={"/clients/"+duplicate.id}>
                      {duplicate.name} {duplicate.internalCode} · 查看档案
                    </a></> :
                   <>有同名客户，请核对证件。不同主体可继续建档。
                     {current?.nameDuplicates.map(c=><a key={c.id} className="block text-primary underline" target="_blank"
                       rel="noreferrer" href={"/clients/"+c.id}>{c.name} {c.internalCode} · 查看档案</a>)}
                   </>}
                </div>
              ) : null}
              <Field label="主要联系电话">
                <Input className="font-mono" placeholder="11 位手机号" {...register("phone")} />
              </Field>

              <Field label="邮箱" error={errors.email?.message}>
                <Input type="email" placeholder="contact@example.com" {...register("email")} />
              </Field>

              <Field label="地址">
                <Input placeholder="详细地址" {...register("address")} />
              </Field>

              {watchedType !== "INDIVIDUAL" && (
                <>
                  <Field label="法定代表人">
                    <Input placeholder="法定代表人姓名" {...register("legalRep")} />
                  </Field>
                  <div className="col-span-2 space-y-1.5">
                    <Label className="text-xs text-muted-foreground">
                      企业 / 机构曾用名（修改客户名称保存时将自动沉淀原名称，用于利益冲突防漏检）
                    </Label>
                    <div className="flex gap-1.5">
                      <Input
                        value={formerNameDraft}
                        onChange={(e) => setFormerNameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addFormerNames(formerNameDraft);
                          }
                        }}
                        onBlur={() => {
                          if (formerNameDraft.trim()) addFormerNames(formerNameDraft);
                        }}
                        placeholder="输入历史曾用名后按回车添加（多个可用顿号「、」分隔）"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-9 shrink-0"
                        onClick={() => addFormerNames(formerNameDraft)}
                      >
                        <Plus className="h-3.5 w-3.5" />
                        添加
                      </Button>
                    </div>
                    {watchedFormerNames.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {watchedFormerNames.map((fn) => (
                          <span
                            key={fn}
                            className="inline-flex items-center gap-1 rounded border border-border bg-muted/50 px-2 py-0.5 text-xs"
                          >
                            曾用名：{fn}
                            <button
                              type="button"
                              aria-label={`移除曾用名 ${fn}`}
                              onClick={() => removeFormerName(fn)}
                              className="text-muted-foreground hover:text-foreground"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </>
              )}

              <Field label="案源">
                <Input placeholder="介绍人 / 公开来源 / 老客户复购" {...register("source")} />
              </Field>

              <Field label="合作状态">
                <Select
                  value={watch("cooperationStatus")}
                  onValueChange={(v) =>
                    setValue("cooperationStatus", v as ClientCreateInput["cooperationStatus"], {
                      shouldDirty: true
                    })
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {COOPERATION_STATUS_OPTIONS.map((s) => (
                      <SelectItem key={s} value={s}>
                        {cooperationStatusLabel[s]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field label="所属行业">
                <Input placeholder="如 制造业 / 互联网 / 房地产" {...register("industry")} />
              </Field>

              {watchedType === "INDIVIDUAL" && (
                <>
                  <Field label="性别">
                    <Select
                      value={watch("gender") || "UNSET"}
                      onValueChange={(v) =>
                        setValue(
                          "gender",
                          v === "UNSET" ? "" : (v as "MALE" | "FEMALE"),
                          { shouldDirty: true }
                        )
                      }
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="未填" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="UNSET">未填</SelectItem>
                        {GENDER_OPTIONS.map((g) => (
                          <SelectItem key={g} value={g}>
                            {genderLabel[g]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>

                  <Field label="民族">
                    <Input placeholder="如 汉族" {...register("ethnicity")} />
                  </Field>
                </>
              )}

              <Field label="标签">
                <TagInput
                  tags={watchedTags || []}
                  onAdd={addTag}
                  onRemove={removeTag}
                />
              </Field>

              <Field label="备注" full>
                <Textarea rows={3} placeholder="可选" {...register("notes")} />
              </Field>
            </Section>

            {/* 联系人 */}
            <Section
              title="联系人"
              action={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    append({
                      name: "",
                      title: "",
                      phone: "",
                      email: "",
                      wechat: "",
                      isPrimary: fields.length===0,
                      notes: ""
                    })
                  }
                  className="h-7 gap-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  添加联系人
                </Button>
              }
            >
              <div className="col-span-2 space-y-3">
                {fields.map((field, idx) => (
                  <div
                    key={field.id}
                    className="rounded-lg border border-border bg-background p-3"
                  >
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">
                        联系人 {idx + 1}
                      </span>
                      <div className="flex items-center gap-2">
                        <label className="flex cursor-pointer items-center gap-1 text-xs text-muted-foreground">
                          <Checkbox
                            checked={watch(`contacts.${idx}.isPrimary`)}
                            onCheckedChange={(c) => {
                              if (c) {
                                // 单选：取消其他主联系人
                                fields.forEach((_, i) => {
                                  setValue(`contacts.${i}.isPrimary`, i === idx);
                                });
                              } else {
                                setValue(`contacts.${idx}.isPrimary`, false);
                              }
                            }}
                          />
                          <Star className="h-3 w-3" /> 主要联系人
                        </label>
                        {fields.length > 1 && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => remove(idx)}
                            className="h-7 w-7 p-0 text-destructive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Field
                        label="姓名"
                        required
                        error={errors.contacts?.[idx]?.name?.message}
                      >
                        <Input
                          placeholder="姓名"
                          {...register(`contacts.${idx}.name`)}
                        />
                      </Field>
                      <Field label="职务">
                        <Input
                          placeholder="法定代表人 / 总经理 / 法务"
                          {...register(`contacts.${idx}.title`)}
                        />
                      </Field>
                      <Field label="电话">
                        <Input
                          className="font-mono"
                          {...register(`contacts.${idx}.phone`)}
                        />
                      </Field>
                      <Field
                        label="邮箱"
                        error={errors.contacts?.[idx]?.email?.message}
                      >
                        <Input
                          type="email"
                          {...register(`contacts.${idx}.email`)}
                        />
                      </Field>
                      <Field label="微信">
                        <Input {...register(`contacts.${idx}.wechat`)} />
                      </Field>
                      <Field label="备注">
                        <Input {...register(`contacts.${idx}.notes`)} />
                      </Field>
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          </div>

          {/* 底栏 */}
          <SheetFooter className="border-t border-border bg-background px-6 py-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isPending}
            >
              取消
            </Button>
            <Button
              type="submit"
              disabled={isPending || blocked}
              className="gap-1.5 "
            >
              {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              {isEdit ? "保存" : "创建客户"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}

function Section({
  title,
  action,
  children
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-6">
      <header className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {title}
          </h3>
        </div>
        {action}
      </header>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{children}</div>
    </section>
  );
}

function Field({
  label,
  required,
  full,
  error,
  children
}: {
  label: string;
  required?: boolean;
  full?: boolean;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", full && "col-span-2")}>
      <Label className="flex items-center gap-1 text-xs">
        {label}
        {required && <span className="text-destructive">*</span>}
      </Label>
      {children}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

function TagInput({
  tags,
  onAdd,
  onRemove
}: {
  tags: string[];
  onAdd: (t: string) => void;
  onRemove: (t: string) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-input bg-background px-2 py-1.5 focus-within:border-primary">
      {tags.map((t) => (
        <span
          key={t}
          className="inline-flex items-center gap-1 rounded-md bg-primary/15 px-2 py-0.5 text-xs text-primary"
        >
          {t}
          <button
            type="button"
            onClick={() => onRemove(t)}
            className="hover:text-foreground"
            aria-label={`移除 ${t}`}
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <input
        type="text"
        placeholder={tags.length === 0 ? "输入后回车添加标签" : ""}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onAdd((e.target as HTMLInputElement).value);
            (e.target as HTMLInputElement).value = "";
          }
        }}
        className="flex-1 min-w-24 border-0 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}
