// One row of a web form per field kind: legacy's label and muted description on the left with the
// control on the right, or a full-width control under the label.
import { cn } from "cn";
import { Check, ChevronRight, Minus, Plus, X } from "lucide-react";
import type { ReactNode } from "react";

import { Icon } from "./Icon";
import { Dot, Menu } from "./Menu";
import { Segmented } from "./Segmented";
import type { Field } from "./types";
import { useNumberText } from "./useNumberText";
import { Badge } from "./web/badge";
import { Button } from "./web/button";
import { Input } from "./web/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./web/select";
import { Slider } from "./web/slider";
import { Switch } from "./web/switch";
import { Textarea } from "./web/textarea";

function Row({
  children,
  description,
  label,
  stack,
}: {
  children?: ReactNode;
  description?: string;
  label?: string;
  /** Wide controls take the full row under the label. */
  stack?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex min-h-14 gap-x-4 gap-y-2 border-t py-3 first:border-t-0",
        stack ? "flex-col" : "items-center justify-between",
      )}
    >
      {label && (
        <div className="grid min-w-0 gap-0.5">
          <span className="text-sm font-medium">{label}</span>
          {description && <span className="text-xs text-muted-foreground">{description}</span>}
        </div>
      )}
      {children}
    </div>
  );
}

/** Numbers keep their text while typed; leaving the field shows the stored value. */
function NumberInput({ field }: { field: Extract<Field, { kind: "text" }> }) {
  const number = useNumberText(field.value, field.onChange);
  return (
    <Input
      aria-label={field.label}
      inputMode="decimal"
      onBlur={number.blur}
      onChange={(event) => number.change(event.target.value)}
      placeholder={field.placeholder}
      value={number.text}
    />
  );
}

export function Control({ field }: { field: Field }) {
  switch (field.kind) {
    case "choice":
      return field.style === "segmented" ? (
        <Row label={field.label} stack={field.options.length > 3}>
          <Segmented
            label={field.label}
            onChange={field.onChange}
            options={field.options}
            value={field.value}
          />
        </Row>
      ) : (
        <Row label={field.label}>
          <Select
            onValueChange={(value) => value !== null && field.onChange(String(value))}
            value={field.value}
          >
            <SelectTrigger className="max-w-60 min-w-36">
              <SelectValue>
                {(value: string) => {
                  const option = field.options.find((each) => each.value === value);
                  return (
                    <span className="flex items-center gap-2 truncate">
                      <Dot tone={option?.tone} />
                      {option?.label}
                    </span>
                  );
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {field.options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  <Dot tone={option.tone} />
                  <span className="flex-1">{option.label}</span>
                  {option.detail && (
                    <span className="text-xs text-muted-foreground">{option.detail}</span>
                  )}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
      );
    case "number":
      return field.style === "stepper" ? (
        <Row label={field.label}>
          <div className="flex items-center gap-1">
            <Button
              aria-label={`Fewer ${field.label}`}
              disabled={field.value <= field.min}
              onClick={() => field.onChange(field.value - field.step)}
              size="icon"
              variant="ghost"
            >
              <Minus />
            </Button>
            <span className="w-8 text-center text-sm tabular-nums">{field.value}</span>
            <Button
              aria-label={`More ${field.label}`}
              disabled={field.value >= field.max}
              onClick={() => field.onChange(field.value + field.step)}
              size="icon"
              variant="ghost"
            >
              <Plus />
            </Button>
          </div>
        </Row>
      ) : (
        <Row label={field.label}>
          <div className="flex w-56 items-center gap-3">
            <div className="min-w-0 flex-1">
              <Slider
                aria-label={field.label}
                max={field.max}
                min={field.min}
                onValueChange={(value) =>
                  field.onChange(Array.isArray(value) ? value[0]! : (value as number))
                }
                step={field.step}
                value={field.value}
              />
            </div>
            <span className="w-10 shrink-0 text-right text-sm text-muted-foreground tabular-nums">
              {field.format ? field.format(field.value) : field.value}
            </span>
          </div>
        </Row>
      );
    case "toggle":
      return (
        <Row description={field.description} label={field.label}>
          <Switch
            aria-label={field.label}
            checked={field.value}
            disabled={field.disabled}
            onCheckedChange={field.onChange}
          />
        </Row>
      );
    case "text":
      return (
        <Row label={field.label} stack>
          {field.multiline ? (
            <Textarea
              aria-label={field.label}
              onChange={(event) => field.onChange(event.target.value)}
              placeholder={field.placeholder}
              value={field.value}
            />
          ) : field.numeric ? (
            <NumberInput field={field} />
          ) : (
            <Input
              aria-label={field.label}
              onChange={(event) => field.onChange(event.target.value)}
              placeholder={field.placeholder}
              value={field.value}
            />
          )}
        </Row>
      );
    case "menu":
      return (
        <Row label={field.label}>
          <Menu
            actions={field.actions}
            icon="more"
            label={`${field.label} Actions`}
            variant="icon"
          />
        </Row>
      );
    case "button":
      return (
        <Row description={field.description} label={field.label}>
          <Button
            disabled={field.action.disabled}
            onClick={field.action.onPress}
            size="sm"
            variant={field.action.destructive ? "destructive" : "outline"}
          >
            {field.action.icon && !field.label && (
              <Icon color="currentColor" name={field.action.icon} size={16} />
            )}
            {field.action.title}
          </Button>
        </Row>
      );
    case "media":
      return (
        <Row label={field.label} stack>
          <div className="flex flex-wrap items-center gap-2">
            {field.items.map((item) => (
              <div
                key={item.id}
                className="group relative size-16 overflow-hidden rounded-lg bg-muted"
              >
                <img alt={item.title} className="size-full object-cover" src={item.thumb} />
                <button
                  aria-label={`Remove ${item.title}`}
                  className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-black/72 text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                  onClick={() => field.onRemove(item.id)}
                  type="button"
                >
                  <X className="size-3" />
                </button>
              </div>
            ))}
            {field.items.length < field.slots && (
              <Menu actions={field.actions} icon="add" label="Add…" variant="chip" />
            )}
          </div>
        </Row>
      );
    case "note":
      return (
        <p className="border-t py-3 text-xs text-muted-foreground first:border-t-0">{field.text}</p>
      );
    case "value":
      return (
        <Row description={field.description} label={field.label}>
          <span className="flex items-center gap-2 text-sm">
            {field.tone && <Dot tone={field.tone} />}
            {field.value}
            {field.badge && <Badge variant="success">{field.badge}</Badge>}
          </span>
        </Row>
      );
    case "check":
      return (
        <button
          aria-pressed={field.value}
          className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-muted"
          onClick={() => field.onChange(!field.value)}
          type="button"
        >
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="line-clamp-2 font-medium">{field.label}</span>
            {field.description && (
              <span className="truncate text-xs text-muted-foreground">{field.description}</span>
            )}
          </span>
          {field.value && <Check className="size-4 text-primary" />}
        </button>
      );
    case "link":
      return (
        <button
          className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 text-left text-sm font-medium hover:bg-muted"
          onClick={field.onPress}
          type="button"
        >
          {field.icon && <Icon color="currentColor" name={field.icon} size={16} />}
          <span className="flex-1">{field.label}</span>
          {field.tone && <Dot tone={field.tone} />}
          {field.detail && <span className="text-muted-foreground">{field.detail}</span>}
          <ChevronRight className="size-4 text-muted-foreground" />
        </button>
      );
  }
}
