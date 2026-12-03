'use client';

import { useCallback, useRef, useState, type FormEvent } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { apiPost } from '@/lib/api-client';
import { formatMoneyDisplay, pickLocalized } from '@/lib/i18n';
import { errorMessageOf, isMoneyInput, toArray } from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  ErrorAlert,
  Field,
  Modal,
  PageFrame,
  Pill,
  SuccessAlert,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { PlatformRole, WorkflowDefinition } from '@/features/finance-admin/types';

interface StepDraft {
  key: string;
  roleId: string;
  actionLabelEn: string;
  actionLabelAr: string;
  requireComment: boolean;
}

interface WorkflowForm {
  docType: string;
  nameEn: string;
  nameAr: string;
  minAmount: string;
  isActive: boolean;
  steps: StepDraft[];
}

function newStep(key: string): StepDraft {
  return { key, roleId: '', actionLabelEn: '', actionLabelAr: '', requireComment: false };
}

export default function PlatformWorkflowsPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const counter = useRef(1);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<WorkflowForm>({
    docType: '',
    nameEn: '',
    nameAr: '',
    minAmount: '0.0000',
    isActive: true,
    steps: [newStep('step-0')],
  });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [docTypeFilter, setDocTypeFilter] = useState('');

  const list = useApiQuery<WorkflowDefinition[]>('/workflows', L.loadFailed);
  const rolesQuery = useApiQuery<PlatformRole[]>(creating || list.data ? '/iam/roles' : null, L.loadFailed);
  const roles = toArray<PlatformRole>(rolesQuery.data);
  const roleName = (id: string) => {
    const r = roles.find((x) => x.id === id);
    return r ? pickLocalized(locale, r.nameEn, r.nameAr) : id.slice(0, 8);
  };
  const canManage = can('workflow:definition:manage');

  const rows = toArray<WorkflowDefinition>(list.data).filter(
    (w) => docTypeFilter.trim() === '' || w.docType.toLowerCase().includes(docTypeFilter.trim().toLowerCase()),
  );

  const closeDialog = useCallback(() => {
    setCreating(false);
    setFormError(null);
  }, []);

  const openCreate = () => {
    counter.current = 1;
    setForm({ docType: '', nameEn: '', nameAr: '', minAmount: '0.0000', isActive: true, steps: [newStep('step-0')] });
    setFormError(null);
    setNotice(null);
    setCreating(true);
  };

  const updateStep = (key: string, patch: Partial<StepDraft>) =>
    setForm((f) => ({ ...f, steps: f.steps.map((s) => (s.key === key ? { ...s, ...patch } : s)) }));

  const addStep = () => {
    const key = `step-${counter.current}`;
    counter.current += 1;
    setForm((f) => ({ ...f, steps: [...f.steps, newStep(key)] }));
  };

  const removeStep = (key: string) =>
    setForm((f) => (f.steps.length > 1 ? { ...f, steps: f.steps.filter((s) => s.key !== key) } : f));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (form.docType.trim().length < 2 || form.nameEn.trim() === '' || form.nameAr.trim() === '') {
      setFormError(L.requiredField);
      return;
    }
    if (!isMoneyInput(form.minAmount)) {
      setFormError(L.invalidAmount);
      return;
    }
    if (form.steps.length === 0 || form.steps.some((s) => s.roleId === '')) {
      setFormError(L.stepsRequired);
      return;
    }
    setSaving(true);
    try {
      await apiPost('/workflows', {
        docType: form.docType.trim().toUpperCase(),
        nameEn: form.nameEn.trim(),
        nameAr: form.nameAr.trim(),
        minAmount: form.minAmount.trim(),
        isActive: form.isActive,
        steps: form.steps.map((s, idx) => ({
          stepOrder: idx + 1,
          roleId: s.roleId,
          actionLabelEn: s.actionLabelEn.trim() === '' ? undefined : s.actionLabelEn.trim(),
          actionLabelAr: s.actionLabelAr.trim() === '' ? undefined : s.actionLabelAr.trim(),
          requireComment: s.requireComment,
        })),
      });
      closeDialog();
      setNotice(L.saved);
      list.reload();
    } catch (err) {
      setFormError(errorMessageOf(err, L.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  const columns: ReadonlyArray<ErpColumn<WorkflowDefinition>> = [
    {
      key: 'doc',
      header: L.docType,
      render: (w) => <span className="font-mono text-xs font-semibold">{w.docType}</span>,
    },
    { key: 'name', header: L.name, render: (w) => pickLocalized(locale, w.nameEn, w.nameAr) },
    {
      key: 'min',
      header: L.minAmount,
      numeric: true,
      render: (w) => (
        <span dir="ltr" className="tabular-nums">
          {formatMoneyDisplay(w.minAmount, locale)}
        </span>
      ),
    },
    {
      key: 'steps',
      header: L.steps,
      render: (w) => (
        <ol className="list-inside list-decimal space-y-0.5 text-xs">
          {w.steps.map((s) => (
            <li key={s.id}>
              {roleName(s.roleId)}
              {s.requireComment ? ` (${L.requireComment})` : ''}
            </li>
          ))}
        </ol>
      ),
    },
    {
      key: 'active',
      header: L.status,
      render: (w) => <Pill tone={w.isActive ? 'green' : 'slate'}>{w.isActive ? L.active : L.inactive}</Pill>,
    },
  ];

  return (
    <PageFrame
      dir={dir}
      title={L.workflowsTitle}
      subtitle={L.workflowsSubtitle}
      actions={
        canManage ? (
          <button type="button" onClick={openCreate} className={primaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {L.newWorkflow}
          </button>
        ) : null
      }
    >
      <SuccessAlert message={notice} />
      <ErrorAlert message={list.error} onRetry={list.reload} retryLabel={L.retry} />

      <ErpDataTable<WorkflowDefinition>
        locale={locale}
        dict={dict}
        columns={columns}
        rows={rows}
        getRowKey={(w) => w.id}
        loading={list.loading}
        searchValue={docTypeFilter}
        onSearchChange={setDocTypeFilter}
        searchPlaceholder={L.docType}
        pageSize={Math.max(rows.length, 1)}
        emptyMessage={L.noResults}
      />

      <Modal
        open={creating}
        title={L.newWorkflow}
        onClose={closeDialog}
        closeLabel={L.close}
        dir={dir}
        wide
        footer={
          <>
            <button type="button" onClick={closeDialog} className={secondaryButtonClass}>
              {L.cancel}
            </button>
            <button type="submit" form="workflow-form" disabled={saving} className={primaryButtonClass}>
              {saving ? L.saving : L.save}
            </button>
          </>
        }
      >
        <form id="workflow-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          {formError ? (
            <div className="sm:col-span-2">
              <ErrorAlert message={formError} />
            </div>
          ) : null}
          <Field label={L.docType} htmlFor="w-doc" required>
            <input
              id="w-doc"
              dir="ltr"
              className={inputClass}
              value={form.docType}
              maxLength={64}
              placeholder="PAYMENT_ENTRY"
              onChange={(e) => setForm({ ...form, docType: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field label={L.minAmount} htmlFor="w-min" required>
            <input
              id="w-min"
              dir="ltr"
              inputMode="decimal"
              className={`${inputClass} text-end`}
              value={form.minAmount}
              onChange={(e) => setForm({ ...form, minAmount: e.target.value })}
            />
          </Field>
          <Field label={L.nameEn} htmlFor="w-name-en" required>
            <input
              id="w-name-en"
              className={inputClass}
              value={form.nameEn}
              maxLength={200}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
            />
          </Field>
          <Field label={L.nameAr} htmlFor="w-name-ar" required>
            <input
              id="w-name-ar"
              dir="rtl"
              className={inputClass}
              value={form.nameAr}
              maxLength={200}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
            />
          </Field>
          <label className="inline-flex items-center gap-2 text-sm text-erp-ink sm:col-span-2">
            <input
              type="checkbox"
              checked={form.isActive}
              onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
              className="h-4 w-4 rounded border-erp-border"
            />
            {L.active}
          </label>

          <div className="space-y-3 sm:col-span-2">
            <div className="flex items-center gap-3">
              <h3 className="min-w-0 flex-1 text-sm font-bold text-erp-ink">{L.steps}</h3>
              <button type="button" onClick={addStep} className={secondaryButtonClass}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                {L.addStep}
              </button>
            </div>
            <ErrorAlert message={rolesQuery.error} onRetry={rolesQuery.reload} retryLabel={L.retry} />
            {form.steps.map((step, idx) => (
              <div key={step.key} className="grid gap-3 rounded-lg border border-erp-border p-3 sm:grid-cols-2">
                <div className="flex items-center gap-2 sm:col-span-2">
                  <span className="text-xs font-bold text-slate-600">
                    {L.stepOrder} {idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() => removeStep(step.key)}
                    disabled={form.steps.length <= 1}
                    aria-label={`${L.removeStep} ${idx + 1}`}
                    className="ms-auto rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-erp-primary"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
                <Field label={L.approverRole} htmlFor={`${step.key}-role`} required>
                  <select
                    id={`${step.key}-role`}
                    className={inputClass}
                    value={step.roleId}
                    onChange={(e) => updateStep(step.key, { roleId: e.target.value })}
                  >
                    <option value="">{rolesQuery.loading ? L.loading : L.select}</option>
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {pickLocalized(locale, r.nameEn, r.nameAr)}
                      </option>
                    ))}
                  </select>
                </Field>
                <label className="inline-flex items-center gap-2 self-end pb-2 text-sm text-erp-ink">
                  <input
                    type="checkbox"
                    checked={step.requireComment}
                    onChange={(e) => updateStep(step.key, { requireComment: e.target.checked })}
                    className="h-4 w-4 rounded border-erp-border"
                  />
                  {L.requireComment}
                </label>
                <Field label={`${L.stepLabelEn} (${L.optional})`} htmlFor={`${step.key}-en`}>
                  <input
                    id={`${step.key}-en`}
                    className={inputClass}
                    value={step.actionLabelEn}
                    maxLength={160}
                    onChange={(e) => updateStep(step.key, { actionLabelEn: e.target.value })}
                  />
                </Field>
                <Field label={`${L.stepLabelAr} (${L.optional})`} htmlFor={`${step.key}-ar`}>
                  <input
                    id={`${step.key}-ar`}
                    dir="rtl"
                    className={inputClass}
                    value={step.actionLabelAr}
                    maxLength={160}
                    onChange={(e) => updateStep(step.key, { actionLabelAr: e.target.value })}
                  />
                </Field>
              </div>
            ))}
          </div>
        </form>
      </Modal>
    </PageFrame>
  );
}
