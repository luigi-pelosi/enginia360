"use client";

import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {isSystemLocale, systemLocales} from '@/lib/locales';

export function DocumentLanguageSelect({id, label, value, emptyLabel, required, disabled, onChange}: {
  id: string; label: string; value?: string; emptyLabel: string; required?: boolean; disabled?: boolean; onChange: (value: string) => void;
}) {
  return <div className="grid min-w-0 gap-1.5">
    <Label htmlFor={id} required={required}>{label}</Label>
    <Select value={isSystemLocale(value) ? value : required ? '' : '__none__'} required={required} disabled={disabled}
      onValueChange={choice => onChange(isSystemLocale(choice) ? choice : '')}>
      <SelectTrigger id={id} className="w-full"><SelectValue placeholder={emptyLabel}/></SelectTrigger>
      <SelectContent>
        {!required && <SelectItem value="__none__">{emptyLabel}</SelectItem>}
        {systemLocales.map(({code, label}) => <SelectItem key={code} value={code}>{label}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>;
}
