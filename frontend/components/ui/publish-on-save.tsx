"use client";

import {useTranslations} from 'next-intl';
import {AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle} from '@/components/ui/alert-dialog';
import {Button} from '@/components/ui/button';

type Props = {open: boolean; onCancel: () => void; onDecision: (publish: boolean) => void; blockedReason?: string};

export function PublishOnSave({open, onCancel, onDecision, blockedReason}: Props) {
  const t = useTranslations('publishOnSave'), a = useTranslations('app');
  return <AlertDialog open={open} onOpenChange={value => {if (!value) onCancel();}}>
    <AlertDialogContent className="sm:max-w-xl">
      <AlertDialogHeader>
        <AlertDialogTitle>{t('title')}</AlertDialogTitle>
        <AlertDialogDescription>{blockedReason || t('description')}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter className="flex-wrap">
        <AlertDialogCancel type="button">{a('cancel')}</AlertDialogCancel>
        <Button type="button" variant={blockedReason ? 'default' : 'outline'} onClick={() => onDecision(false)}>{t('draft')}</Button>
        <Button type="button" disabled={!!blockedReason} onClick={() => {if (!blockedReason) onDecision(true);}}>{t('publish')}</Button>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
