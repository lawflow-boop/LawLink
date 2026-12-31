"use client";

import type { CustomFieldDef } from "@prisma/client";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type FieldDef = Pick<
  CustomFieldDef,
  "id" | "key" | "label" | "fieldType" | "options" | "required"
>;

export function CustomFieldInputs({ defs, draft, set }: {
  defs: FieldDef[];
  draft: Record<string, string>;
  set: (key: string, value: string) => void;
}) {
  return (
    <section className="grid grid-cols-1 gap-3 rounded-md border bg-card p-3 sm:grid-cols-2">
      <h3 className="col-span-full text-sm font-semibold">自定义信息</h3>
      {defs.map((d) => (
        <div key={d.id} className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground">
            {d.label}
            {d.required && <span className="ml-0.5 text-destructive">*</span>}
          </label>
          {d.fieldType === "SELECT" ? (
            <Select value={draft[d.key] ?? ""} onValueChange={(v) => set(d.key, v)}>
              <SelectTrigger aria-label={d.label}>
                <SelectValue placeholder="请选择" />
              </SelectTrigger>
              <SelectContent>
                {d.options.map((o) => (
                  <SelectItem key={o} value={o}>
                    {o}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input aria-label={d.label}
              type={d.fieldType === "NUMBER" ? "number" : d.fieldType === "DATE" ? "date" : "text"}
              value={draft[d.key] ?? ""}
              onChange={(e) => set(d.key, e.target.value)}
            />
          )}
        </div>
      ))}
    </section>
  );
}
