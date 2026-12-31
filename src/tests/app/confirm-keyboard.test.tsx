import { afterEach, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfirmHost, confirmDialog, promptDialog } from "@/components/patterns/confirm-dialog";

afterEach(cleanup);

it("危险确认初始聚焦取消，取消不执行操作", async () => {
  render(<ConfirmHost />);
  let result!: Promise<boolean>;
  act(() => { result = confirmDialog({ title: "归档示例", danger: true }); });
  const cancel = await screen.findByRole("button", { name: "取消" });
  await waitFor(() => expect(cancel).toHaveFocus());
  fireEvent.click(cancel);
  await expect(result).resolves.toBe(false);
});

it("必填说明与提示关联，输入法确认不会提前提交", async () => {
  render(<ConfirmHost />);
  let result!: Promise<string | null>;
  act(() => { result = promptDialog({ title: "退回示例", label: "退回原因", required: true }); });
  const input = await screen.findByRole("textbox", { name: /退回原因/ });
  fireEvent.click(screen.getByRole("button", { name: "确认" }));
  expect(input).toHaveAccessibleDescription("请填写退回原因");
  fireEvent.change(input, { target: { value: "请补充凭证" } });
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true, isComposing: true });
  expect(screen.getByRole("dialog")).toBeVisible();
  fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
  await expect(result).resolves.toBe("请补充凭证");
});
