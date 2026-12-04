export const DATA_SCOPES = ['ALL', 'COMPANY', 'BRANCH', 'OWN'] as const;

export type DataScope = (typeof DATA_SCOPES)[number];

export type PermissionCode = `${string}:${string}:${string}`;

export const DATA_SCOPE_RANK: Record<DataScope, number> = {
  OWN: 1,
  BRANCH: 2,
  COMPANY: 3,
  ALL: 4,
};

export const CORE_PERMISSIONS = {
  iam: {
    userRead: 'iam:user:read',
    userManage: 'iam:user:manage',
    roleRead: 'iam:role:read',
    roleManage: 'iam:role:manage',
  },
  org: {
    companyRead: 'org:company:read',
    companyManage: 'org:company:manage',
    branchRead: 'org:branch:read',
    branchManage: 'org:branch:manage',
    fiscalRead: 'org:fiscal:read',
    fiscalManage: 'org:fiscal:manage',
  },
  sequences: {
    read: 'sequences:sequence:read',
    manage: 'sequences:sequence:manage',
  },
  workflow: {
    read: 'workflow:definition:read',
    manage: 'workflow:definition:manage',
  },
  audit: {
    read: 'audit:log:read',
  },
  customFields: {
    read: 'custom_fields:definition:read',
    manage: 'custom_fields:definition:manage',
  },
  attachments: {
    read: 'attachments:file:read',
    upload: 'attachments:file:upload',
    delete: 'attachments:file:delete',
  },
  notifications: {
    read: 'notifications:message:read',
    manage: 'notifications:message:manage',
  },
  printing: {
    render: 'printing:document:render',
  },
  masterData: {
    partnerRead: 'master_data:partner:read',
    partnerManage: 'master_data:partner:manage',
    itemRead: 'master_data:item:read',
    itemManage: 'master_data:item:manage',
    uomRead: 'master_data:uom:read',
    uomManage: 'master_data:uom:manage',
    priceListRead: 'master_data:price_list:read',
    priceListManage: 'master_data:price_list:manage',
  },
  inventory: {
    warehouseRead: 'inventory:warehouse:read',
    warehouseManage: 'inventory:warehouse:manage',
    ledgerRead: 'inventory:ledger:read',
    ledgerAdjust: 'inventory:ledger:adjust',
    ledgerTransfer: 'inventory:ledger:transfer',
  },
  sales: {
    quotationRead: 'sales:quotation:read',
    quotationCreate: 'sales:quotation:create',
    orderRead: 'sales:order:read',
    orderCreate: 'sales:order:create',
    deliveryRead: 'sales:delivery:read',
    deliveryPost: 'sales:delivery:post',
    invoiceRead: 'sales:invoice:read',
    invoiceCreate: 'sales:invoice:create',
    invoiceUpdate: 'sales:invoice:update',
    invoiceSubmit: 'sales:invoice:submit',
    invoiceApprove: 'sales:invoice:approve',
    invoicePost: 'sales:invoice:post',
    invoiceReverse: 'sales:invoice:reverse',
    invoicePrint: 'sales:invoice:print',
  },
  purchasing: {
    orderRead: 'purchasing:order:read',
    orderCreate: 'purchasing:order:create',
    orderApprove: 'purchasing:order:approve',
    receiptRead: 'purchasing:receipt:read',
    receiptPost: 'purchasing:receipt:post',
    billRead: 'purchasing:bill:read',
    billCreate: 'purchasing:bill:create',
    billSubmit: 'purchasing:bill:submit',
    billApprove: 'purchasing:bill:approve',
    billPost: 'purchasing:bill:post',
    billReverse: 'purchasing:bill:reverse',
  },
  treasury: {
    accountRead: 'treasury:account:read',
    accountManage: 'treasury:account:manage',
    paymentRead: 'treasury:payment:read',
    paymentCreate: 'treasury:payment:create',
    paymentSubmit: 'treasury:payment:submit',
    paymentApprove: 'treasury:payment:approve',
    paymentPost: 'treasury:payment:post',
    paymentReverse: 'treasury:payment:reverse',
  },
  accounting: {
    coaRead: 'accounting:coa:read',
    coaManage: 'accounting:coa:manage',
    taxRead: 'accounting:tax:read',
    taxManage: 'accounting:tax:manage',
    currencyRead: 'accounting:currency:read',
    currencyManage: 'accounting:currency:manage',
    journalRead: 'accounting:journal:read',
    journalCreate: 'accounting:journal:create',
    journalPost: 'accounting:journal:post',
    journalReverse: 'accounting:journal:reverse',
    reportRead: 'accounting:report:read',
    /** Manual journals touching AR/AP/Inventory/GRNI control accounts (R2 m1). Appended last: order is stable. */
    journalPostControl: 'accounting:journal:post_control',
  },
} as const;

export const ALL_CORE_PERMISSIONS: readonly PermissionCode[] = Object.values(
  CORE_PERMISSIONS,
).flatMap((group) => Object.values(group)) as PermissionCode[];

export function hasPermission(
  userPermissions: readonly string[],
  required: PermissionCode | string,
): boolean {
  const parts = required.split(':');
  if (parts.length !== 3) {
    return false;
  }
  const [reqModule, reqResource, reqAction] = parts;
  if (!reqModule || !reqResource || !reqAction) {
    return false;
  }

  for (const granted of userPermissions) {
    if (granted === required || granted === '*:*:*') {
      return true;
    }
    const gParts = granted.split(':');
    if (gParts.length !== 3) {
      continue;
    }
    const [gMod, gRes, gAct] = gParts;
    const modMatches = gMod === '*' || gMod === reqModule;
    const resMatches = gRes === '*' || gRes === reqResource;
    const actMatches = gAct === '*' || gAct === reqAction;
    if (modMatches && resMatches && actMatches) {
      return true;
    }
  }

  return false;
}

export function resolveEffectiveScope(scopes: readonly DataScope[]): DataScope {
  if (scopes.length === 0) {
    return 'OWN';
  }
  let best: DataScope = 'OWN';
  for (const scope of scopes) {
    if (DATA_SCOPE_RANK[scope] > DATA_SCOPE_RANK[best]) {
      best = scope;
    }
  }
  return best;
}
