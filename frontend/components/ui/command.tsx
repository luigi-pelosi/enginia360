"use client";

import type {ComponentProps, ReactNode} from 'react';
import {Command as CommandPrimitive} from 'cmdk';
import {Search} from 'lucide-react';
import {cn} from '@/lib/utils';

// shadcn/ui New York Command primitives, using React 19 ref props.
export function Command({className, ...props}: ComponentProps<typeof CommandPrimitive>) {
  return <CommandPrimitive className={cn('flex w-full flex-col overflow-hidden rounded-md bg-popover text-popover-foreground', className)} {...props}/>;
}

export function CommandInput({className, expanded, trailing, ...props}: ComponentProps<typeof CommandPrimitive.Input> & {expanded?: boolean; trailing?: ReactNode}) {
  return <div className="flex h-9 min-w-0 items-center gap-1 rounded-md border border-input px-3 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30 has-disabled:opacity-50" data-slot="command-input-wrapper">
    <CommandPrimitive.Input className={cn('h-full w-full min-w-0 truncate bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-sm', className)} {...props} asChild>
      <input aria-expanded={expanded}/>
    </CommandPrimitive.Input>
    {trailing ?? <Search aria-hidden="true" className="size-4 shrink-0 opacity-50"/>}
  </div>;
}

export function CommandList({className, ...props}: ComponentProps<typeof CommandPrimitive.List>) {
  return <CommandPrimitive.List className={cn('max-h-40 overflow-y-auto overflow-x-hidden', className)} {...props}/>;
}

export function CommandGroup({className, ...props}: ComponentProps<typeof CommandPrimitive.Group>) {
  return <CommandPrimitive.Group className={cn('min-w-0 [&_[cmdk-group-heading]]:break-words [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground [&_[cmdk-item]]:pl-4', className)} {...props}/>;
}

export function CommandItem({className, ...props}: ComponentProps<typeof CommandPrimitive.Item>) {
  return <CommandPrimitive.Item className={cn('flex cursor-default select-none items-center gap-2 break-words rounded-sm px-2 py-1.5 text-sm outline-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground', className)} {...props}/>;
}
