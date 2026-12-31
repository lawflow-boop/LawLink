"use client";

import { useId, useTransition } from "react";
import { useForm, type UseFormRegisterReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { changeMyPassword } from "@/server/users/actions";
import { actionErrorMessage } from "@/lib/action-error";

const schema = z
  .object({
    currentPassword: z.string().min(1, "请输入当前密码"),
    newPassword: z.string().min(8, "新密码至少 8 位").max(128),
    confirmPassword: z.string()
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    message: "两次输入的新密码不一致",
    path: ["confirmPassword"]
  });

type FormValues = z.infer<typeof schema>;

export function ChangePasswordForm() {
  const [isPending, startTransition] = useTransition();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors }
  } = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { currentPassword: "", newPassword: "", confirmPassword: "" }
  });

  function onSubmit(values: FormValues) {
    startTransition(async () => {
      try {
        await changeMyPassword({
          currentPassword: values.currentPassword,
          newPassword: values.newPassword
        });
        toast.success("密码已修改");
        reset();
      } catch (err) {
        toast.error("修改失败", { description: actionErrorMessage(err) });
      }
    });
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="max-w-md space-y-4">
      <Field label="当前密码" error={errors.currentPassword?.message} input={register("currentPassword")} />
      <Field label="新密码（至少 8 位）" error={errors.newPassword?.message} input={register("newPassword")} />
      <Field label="确认新密码" error={errors.confirmPassword?.message} input={register("confirmPassword")} />
      <Button type="submit" disabled={isPending} className="gap-1.5">
        {isPending && <Loader2 className="h-4 w-4 animate-spin" />}
        修改密码
      </Button>
    </form>
  );
}

function Field({ label, error, input }: {
  label: string;
  error?: string;
  input: UseFormRegisterReturn<keyof FormValues>;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Input
        {...input}
        id={id}
        type="password"
        autoComplete={input.name === "currentPassword" ? "current-password" : "new-password"}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error && <p role="alert" id={`${id}-error`} className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
