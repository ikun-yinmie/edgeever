import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export { buildNotebookTree, type NotebookNode, type NotebookNodeComparator } from "@edgeever/shared/notebook-tree";

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs));

export const formatDateTime = (value: string) =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));

export const parseTagsText = (value: string) =>
  value
    .split(/[,，\n]+/)
    .map((tag) => tag.trim().replace(/^#/, ""))
    .filter(Boolean);
