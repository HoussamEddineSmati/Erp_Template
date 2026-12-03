'use client';

import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { ErpDataTable, type ErpColumn } from '@/components/erp/ErpDataTable';
import { apiPatch, apiPost } from '@/lib/api-client';
import { pickLocalized } from '@/lib/i18n';
import { errorMessageOf, formatDateTime, toArray } from '@/features/finance-admin/helpers';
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
import type { PlatformRole, PlatformUser } from '@/features/finance-admin/types';

const PAGE_SIZE = 20;

interface UserForm {
  email: string;
  password: string;
  fullNameEn: string;
  fullNameAr: string;
  preferredLocale: 'en' | 'ar';
  isActive: boolean;
  roleIds: string[];
}

const EMPTY_FORM: UserForm = {
  email: '',
  password: '',
  fullNameEn: '',
  fullNameAr: '',
  preferredLocale: 'en',
  isActive: true,
  roleIds: [],
};

export default function PlatformUsersPage() {
  const { locale, dir, dict, L, can } = useFinance();
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<PlatformUser | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<UserForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const usersQuery = useApiQuery<PlatformUser[]>('/iam/users', L.loadFailed);
  const dialogOpen = creating || editing !== null;
  const rolesQuery = useApiQuery<PlatformRole[]>(dialogOpen ? '/iam/roles' : null, L.loadFailed);
  const roles = toArray<PlatformRole>(rolesQuery.data);
  const canManage = can('iam:user:manage');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = toArray<PlatformUser>(usersQuery.data);
    if (q === '') {
      return all;
    }
    return all.filter(
      (u) =>
        u.email.toLowerCase().includes(q) ||
        u.fullNameEn.toLowerCase().includes(q) ||
        u.fullNameAr.includes(search.trim()),
    );
  }, [usersQuery.data, search]);

  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const closeDialog = useCallback(() => {
    setCreating(false);
    setEditing(null);
    setFormError(null);
  }, []);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setFormError(null);
    setNotice(null);
    setEditing(null);
    setCreating(true);
  };

  const openEdit = (user: PlatformUser) => {
    if (!canManage) {
      return;
    }
    setForm({
      email: user.email,
      password: '',
      fullNameEn: user.fullNameEn,
      fullNameAr: user.fullNameAr,
      preferredLocale: user.preferredLocale,
      isActive: user.isActive,
      roleIds: [],
    });
    setFormError(null);
    setNotice(null);
    setCreating(false);
    setEditing(user);
  };

  const toggleRole = (roleId: string) =>
    setForm((f) => ({
      ...f,
      roleIds: f.roleIds.includes(roleId) ? f.roleIds.filter((r) => r !== roleId) : [...f.roleIds, roleId],
    }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    if (form.fullNameEn.trim() === '' || form.fullNameAr.trim() === '') {
      setFormError(L.requiredField);
      return;
    }
    if (!editing) {
      if (!/^\S+@\S+\.\S+$/.test(form.email.trim()) || form.password.length < 8) {
        setFormError(`${L.email} / ${L.password}: ${L.passwordHint}`);
        return;
      }
      if (form.roleIds.length === 0) {
        setFormError(L.rolesRequired);
        return;
      }
    }
    setSaving(true);
    try {
      if (editing) {
        await apiPatch(`/iam/users/${editing.id}`, {
          fullNameEn: form.fullNameEn.trim(),
          fullNameAr: form.fullNameAr.trim(),
          preferredLocale: form.preferredLocale,
          isActive: form.isActive,
          ...(form.roleIds.length > 0 ? { roleIds: form.roleIds } : {}),
        });
      } else {
        await apiPost('/iam/users', {
          email: form.email.trim(),
          password: form.password,
          fullNameEn: form.fullNameEn.trim(),
          fullNameAr: form.fullNameAr.trim(),
          preferredLocale: form.preferredLocale,
          roleIds: form.roleIds,
        });
      }
      closeDialog();
      setNotice(L.saved);
      usersQuery.reload();
    } catch (err) {
      setFormError(errorMessageOf(err, L.saveFailed));
    } finally {
      setSaving(false);
    }
  };

  const columns: ReadonlyArray<ErpColumn<PlatformUser>> = [
    {
      key: 'email',
      header: L.email,
      render: (u) => <span dir="ltr">{u.email}</span>,
    },
    { key: 'name', header: L.name, render: (u) => pickLocalized(locale, u.fullNameEn, u.fullNameAr) },
    {
      key: 'locale',
      header: L.preferredLocale,
      render: (u) => (u.preferredLocale === 'ar' ? L.localeAr : L.localeEn),
    },
    { key: 'last', header: L.lastLogin, render: (u) => formatDateTime(u.lastLoginAt, locale) },
    {
      key: 'status',
      header: L.status,
      render: (u) => <Pill tone={u.isActive ? 'green' : 'slate'}>{u.isActive ? L.active : L.inactive}</Pill>,
    },
  ];

  return (
    <PageFrame
      dir={dir}
      title={L.usersTitle}
      subtitle={L.usersSubtitle}
      actions={
        canManage ? (
          <button type="button" onClick={openCreate} className={primaryButtonClass}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            {L.newUser}
          </button>
        ) : null
      }
    >
      <SuccessAlert message={notice} />
      <ErrorAlert message={usersQuery.error} onRetry={usersQuery.reload} retryLabel={L.retry} />

      <ErpDataTable<PlatformUser>
        locale={locale}
        dict={dict}
        columns={columns}
        rows={pageRows}
        getRowKey={(u) => u.id}
        loading={usersQuery.loading}
        searchValue={search}
        onSearchChange={(v) => {
          setSearch(v);
          setPage(1);
        }}
        searchPlaceholder={L.searchUsers}
        onRowClick={canManage ? openEdit : undefined}
        page={page}
        pageSize={PAGE_SIZE}
        totalRows={filtered.length}
        onPageChange={setPage}
        emptyMessage={L.noResults}
      />

      <Modal
        open={dialogOpen}
        title={editing ? L.editUser : L.newUser}
        onClose={closeDialog}
        closeLabel={L.close}
        dir={dir}
        footer={
          <>
            <button type="button" onClick={closeDialog} className={secondaryButtonClass}>
              {L.cancel}
            </button>
            <button type="submit" form="user-form" disabled={saving} className={primaryButtonClass}>
              {saving ? L.saving : L.save}
            </button>
          </>
        }
      >
        <form id="user-form" onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          {formError ? (
            <div className="sm:col-span-2">
              <ErrorAlert message={formError} />
            </div>
          ) : null}
          <Field label={L.email} htmlFor="u-email" required>
            <input
              id="u-email"
              type="email"
              dir="ltr"
              className={inputClass}
              value={form.email}
              disabled={editing !== null}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </Field>
          {!editing ? (
            <Field label={L.password} htmlFor="u-password" required hint={L.passwordHint}>
              <input
                id="u-password"
                type="password"
                dir="ltr"
                autoComplete="new-password"
                className={inputClass}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
              />
            </Field>
          ) : null}
          <Field label={L.fullNameEn} htmlFor="u-name-en" required>
            <input
              id="u-name-en"
              className={inputClass}
              value={form.fullNameEn}
              maxLength={200}
              onChange={(e) => setForm({ ...form, fullNameEn: e.target.value })}
            />
          </Field>
          <Field label={L.fullNameAr} htmlFor="u-name-ar" required>
            <input
              id="u-name-ar"
              dir="rtl"
              className={inputClass}
              value={form.fullNameAr}
              maxLength={200}
              onChange={(e) => setForm({ ...form, fullNameAr: e.target.value })}
            />
          </Field>
          <Field label={L.preferredLocale} htmlFor="u-locale">
            <select
              id="u-locale"
              className={inputClass}
              value={form.preferredLocale}
              onChange={(e) => setForm({ ...form, preferredLocale: e.target.value as 'en' | 'ar' })}
            >
              <option value="en">{L.localeEn}</option>
              <option value="ar">{L.localeAr}</option>
            </select>
          </Field>
          {editing ? (
            <label className="inline-flex items-center gap-2 self-end pb-2 text-sm text-erp-ink">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                className="h-4 w-4 rounded border-erp-border"
              />
              {L.active}
            </label>
          ) : null}
          <fieldset className="sm:col-span-2">
            <legend className="mb-1 text-xs font-semibold text-slate-700">
              {L.roles}
              {!editing ? <span className="ms-0.5 text-rose-600">*</span> : null}
            </legend>
            {editing ? <p className="mb-2 text-xs text-erp-muted">{L.rolesReplaceHint}</p> : null}
            <ErrorAlert message={rolesQuery.error} onRetry={rolesQuery.reload} retryLabel={L.retry} />
            {rolesQuery.loading ? (
              <p className="text-sm text-erp-muted">{L.loading}</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {roles.map((role) => (
                  <label key={role.id} className="inline-flex items-center gap-2 text-sm text-erp-ink">
                    <input
                      type="checkbox"
                      checked={form.roleIds.includes(role.id)}
                      onChange={() => toggleRole(role.id)}
                      className="h-4 w-4 rounded border-erp-border"
                    />
                    {pickLocalized(locale, role.nameEn, role.nameAr)}
                  </label>
                ))}
              </div>
            )}
          </fieldset>
        </form>
      </Modal>
    </PageFrame>
  );
}
