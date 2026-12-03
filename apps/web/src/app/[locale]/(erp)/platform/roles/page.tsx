'use client';

import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { apiPost } from '@/lib/api-client';
import { pickLocalized } from '@/lib/i18n';
import { errorMessageOf, groupPermissionsByModule, toArray } from '@/features/finance-admin/helpers';
import { useApiQuery, useFinance } from '@/features/finance-admin/hooks';
import {
  EmptyBlock,
  ErrorAlert,
  Field,
  LoadingBlock,
  Modal,
  PageFrame,
  Pill,
  SuccessAlert,
  inputClass,
  primaryButtonClass,
  secondaryButtonClass,
} from '@/features/finance-admin/ui';
import type { DataScopeValue, PlatformPermission, PlatformRole } from '@/features/finance-admin/types';

interface RoleForm {
  code: string;
  nameEn: string;
  nameAr: string;
  dataScope: DataScopeValue;
  permissionIds: string[];
}

const EMPTY_FORM: RoleForm = { code: '', nameEn: '', nameAr: '', dataScope: 'BRANCH', permissionIds: [] };

export default function PlatformRolesPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<RoleForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [permFilter, setPermFilter] = useState('');

  const rolesQuery = useApiQuery<PlatformRole[]>('/iam/roles', L.loadFailed);
  const permsQuery = useApiQuery<PlatformPermission[]>('/iam/permissions', L.loadFailed);
  const roles = toArray<PlatformRole>(rolesQuery.data);
  const permissions = useMemo(() => toArray<PlatformPermission>(permsQuery.data), [permsQuery.data]);
  const canManage = can('iam:role:manage');

  const groups = useMemo(() => {
    const q = permFilter.trim().toLowerCase();
    const filtered =
      q === ''
        ? permissions
        : permissions.filter(
            (p) =>
              p.code.toLowerCase().includes(q) ||
              p.descriptionEn.toLowerCase().includes(q) ||
              p.descriptionAr.includes(permFilter.trim()),
          );
    return groupPermissionsByModule(filtered);
  }, [permissions, permFilter]);

  const scopeLabels: Record<DataScopeValue, string> = {
    ALL: L.scopeAll,
    COMPANY: L.scopeCompany,
    BRANCH: L.scopeBranch,
    OWN: L.scopeOwn,
  };

  const closeDialog = useCallback(() => {
    setCreating(false);
    setFormError(null);
  }, []);

  const togglePermission = (id: string) =>
    setForm((f) => ({
      ...f,
      permissionIds: f.permissionIds.includes(id)
        ? f.permissionIds.filter((p) => p !== id)
        : [...f.permissionIds, id],
    }));

  const toggleModule = (ids: string[], allSelected: boolean) =>
    setForm((f) => {
      const rest = f.permissionIds.filter((id) => !ids.includes(id));
      return { ...f, permissionIds: allSelected ? rest : [...rest, ...ids] };
    });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (form.code.trim().length < 2 || form.nameEn.trim() === '' || form.nameAr.trim() === '') {
      setFormError(L.requiredField);
      return;
    }
    setSaving(true);
    try {
      await apiPost('/iam/roles', {
        code: form.code.trim(),
        nameEn: form.nameEn.trim(),
        nameAr: form.nameAr.trim(),
        dataScope: form.dataScope,
        permissionIds: form.permissionIds,
      });
      closeDialog();
      setNotice(L.saved);
      rolesQuery.reload();
    } catch (err) {
      setFormError(errorMessageOf(err, L.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  const roleColumns: ReadonlyArray<ErpColumn<PlatformRole>> = [
    { key: 'code', header: L.code, render: (r) => <span className="font-mono text-xs font-semibold">{r.code}</span> },
    { key: 'name', header: L.name, render: (r) => pickLocalized(locale, r.nameEn, r.nameAr) },
    {
      key: 'scope',
      header: L.dataScope,
      render: (r) => (r.dataScope ? scopeLabels[r.dataScope] : ''),
    },
    {
      key: 'system',
      header: L.type,
      render: (r) => (r.isSystem ? <Pill tone="blue">{L.system}</Pill> : null),
    },
  ];

  const permColumns: ReadonlyArray<ErpColumn<PlatformPermission>> = [
    {
      key: 'code',
      header: L.permissionCode,
      render: (p) => (
        <span dir="ltr" className="font-mono text-xs">
          {p.code}
        </span>
      ),
    },
    { key: 'module', header: L.module, render: (p) => dict.modules[p.module as keyof typeof dict.modules] ?? p.module },
    { key: 'desc', header: L.description, render: (p) => pickLocalized(locale, p.descriptionEn, p.descriptionAr) },
  ];

  return (
    <PageFrame
      dir={dir}
      title={L.rolesTitle}
      subtitle={L.rolesSubtitle}
      actions={
        canManage ? (
          <button
            type="button"
            onClick={() => {
              setForm(EMPTY_FORM);
              setFormError(null);
              setNotice(null);
              setCreating(true);
            }}
            className={primaryButtonClass}
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            {L.newRole}
          </button>
        ) : null
      }
    >
      <SuccessAlert message={notice} />
      <ErrorAlert message={rolesQuery.error} onRetry={rolesQuery.reload} retryLabel={L.retry} />

      <ErpDataTable<PlatformRole>
        locale={locale}
        dict={dict}
        columns={roleColumns}
        rows={roles}
        getRowKey={(r) => r.id}
        loading={rolesQuery.loading}
        pageSize={Math.max(roles.length, 1)}
        emptyMessage={L.noResults}
      />

      <h2 className="pt-2 text-base font-bold text-erp-ink">{L.permissionsCatalogue}</h2>
      <ErrorAlert message={permsQuery.error} onRetry={permsQuery.reload} retryLabel={L.retry} />
      <ErpDataTable<PlatformPermission>
        locale={locale}
        dict={dict}
        columns={permColumns}
        rows={permissions.filter((p) => {
          const q = permFilter.trim().toLowerCase();
          return q === '' || p.code.toLowerCase().includes(q);
        })}
        getRowKey={(p) => p.id}
        loading={permsQuery.loading}
        searchValue={permFilter}
        onSearchChange={setPermFilter}
        pageSize={Math.max(permissions.length, 1)}
        emptyMessage={L.noResults}
      />

      <Modal
        open={creating}
        title={L.newRole}
        onClose={closeDialog}
        closeLabel={L.close}
        dir={dir}
        wide
        footer={
          <>
            <button type="button" onClick={closeDialog} className={secondaryButtonClass}>
              {L.cancel}
            </button>
            <button type="submit" form="role-form" disabled={saving} className={primaryButtonClass}>
              {saving ? L.saving : L.save}
            </button>
          </>
        }
      >
        <form id="role-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          {formError ? (
            <div className="sm:col-span-2">
              <ErrorAlert message={formError} />
            </div>
          ) : null}
          <Field label={L.code} htmlFor="r-code" required>
            <input
              id="r-code"
              dir="ltr"
              className={inputClass}
              value={form.code}
              maxLength={64}
              onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
            />
          </Field>
          <Field label={L.dataScope} htmlFor="r-scope" required>
            <select
              id="r-scope"
              className={inputClass}
              value={form.dataScope}
              onChange={(e) => setForm({ ...form, dataScope: e.target.value as DataScopeValue })}
            >
              {(Object.keys(scopeLabels) as DataScopeValue[]).map((s) => (
                <option key={s} value={s}>
                  {scopeLabels[s]}
                </option>
              ))}
            </select>
          </Field>
          <Field label={L.nameEn} htmlFor="r-name-en" required>
            <input
              id="r-name-en"
              className={inputClass}
              value={form.nameEn}
              maxLength={200}
              onChange={(e) => setForm({ ...form, nameEn: e.target.value })}
            />
          </Field>
          <Field label={L.nameAr} htmlFor="r-name-ar" required>
            <input
              id="r-name-ar"
              dir="rtl"
              className={inputClass}
              value={form.nameAr}
              maxLength={200}
              onChange={(e) => setForm({ ...form, nameAr: e.target.value })}
            />
          </Field>

          <div className="space-y-3 sm:col-span-2">
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="text-sm font-bold text-erp-ink">{L.permissions}</h3>
              <span className="text-xs text-erp-muted">
                {form.permissionIds.length} {L.selectedPermissions}
              </span>
              <input
                type="search"
                aria-label={dict.common.search}
                placeholder={dict.common.search}
                className={`${inputClass} ms-auto max-w-56`}
                value={permFilter}
                onChange={(e) => setPermFilter(e.target.value)}
              />
            </div>
            {permsQuery.loading ? (
              <LoadingBlock label={L.loading} />
            ) : groups.length === 0 ? (
              <EmptyBlock label={L.noResults} />
            ) : (
              <div className="max-h-80 space-y-3 overflow-y-auto rounded-lg border border-erp-border p-3">
                {groups.map((g) => {
                  const ids = g.items.map((p) => p.id);
                  const allSelected = ids.every((id) => form.permissionIds.includes(id));
                  return (
                    <fieldset key={g.module}>
                      <legend className="flex items-center gap-2 text-xs font-bold uppercase text-slate-600">
                        <input
                          type="checkbox"
                          aria-label={g.module}
                          checked={allSelected}
                          onChange={() => toggleModule(ids, allSelected)}
                          className="h-4 w-4 rounded border-erp-border"
                        />
                        {dict.modules[g.module as keyof typeof dict.modules] ?? g.module}
                      </legend>
                      <div className="mt-1 grid gap-1 sm:grid-cols-2">
                        {g.items.map((p) => (
                          <label key={p.id} className="inline-flex items-center gap-2 text-xs text-erp-ink">
                            <input
                              type="checkbox"
                              checked={form.permissionIds.includes(p.id)}
                              onChange={() => togglePermission(p.id)}
                              className="h-4 w-4 rounded border-erp-border"
                            />
                            <span dir="ltr" className="font-mono">
                              {p.code}
                            </span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  );
                })}
              </div>
            )}
          </div>
        </form>
      </Modal>
    </PageFrame>
  );
}
