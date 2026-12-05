import { useId } from "react";
import { useTranslation } from "react-i18next";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";

/** A local display preference, so reading mode does not disable this control. */
export const ArithmeticHintsMenuItem = ({
  checked,
  disabled = false,
  onCheckedChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (enabled: boolean) => void;
}) => {
  const { t } = useTranslation();
  const descriptionId = useId();
  return (
    <DropdownMenuCheckboxItem
      className="cursor-pointer items-start whitespace-normal py-2 text-slate-700 dark:text-slate-200"
      checked={checked}
      disabled={disabled}
      aria-label={t("arithmeticHints.label")}
      aria-describedby={descriptionId}
      onCheckedChange={(value) => onCheckedChange(value === true)}
    >
      <span className="min-w-0 space-y-1">
        <span className="block text-sm">{t("arithmeticHints.label")}</span>
        <span id={descriptionId} className="block text-xs leading-relaxed text-slate-500 dark:text-slate-400">
          {t("arithmeticHints.description")}
        </span>
      </span>
    </DropdownMenuCheckboxItem>
  );
};
