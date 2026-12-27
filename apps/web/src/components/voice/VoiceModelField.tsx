import { Button, Input, Label, Popover, PopoverContent, PopoverTrigger } from "@livingbot/ui-web";
import { useId, useState } from "react";
import type { VoiceModelEntry } from "../../../../../packages/contracts/src/voice-models";

/** A model-name input with an optional picker over upstream-probed models. */
export function VoiceModelField({
  label,
  value,
  onChange,
  models,
  disabled,
  placeholder = "输入模型名称",
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  models: VoiceModelEntry[];
  disabled: boolean;
  placeholder?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const matches = models.filter((model) =>
    `${model.id} ${model.label}`.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          aria-label={label}
          value={value}
          disabled={disabled}
          maxLength={200}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <Button variant="outline" disabled={disabled || !models.length}>
                选择
              </Button>
            }
          />
          <PopoverContent className="w-80 p-2">
            <Input
              aria-label={`搜索${label}`}
              type="search"
              placeholder="搜索上游模型"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            <div
              className="mt-2 max-h-64 overflow-y-auto"
              role="listbox"
              aria-label={`${label}列表`}
            >
              {matches.map((model) => (
                <button
                  key={model.id}
                  type="button"
                  role="option"
                  aria-selected={model.id === value}
                  onClick={() => {
                    onChange(model.id);
                    setOpen(false);
                  }}
                  className="block w-full rounded-md px-2 py-2 text-left text-sm hover:bg-muted"
                >
                  <span className="block break-all">{model.id}</span>
                  {model.label !== model.id && (
                    <span className="text-xs text-muted-foreground">{model.label}</span>
                  )}
                </button>
              ))}
              {!matches.length && (
                <p className="p-2 text-sm text-muted-foreground">没有匹配的模型</p>
              )}
            </div>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}
