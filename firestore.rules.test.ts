/**
 * Security Rule Verification Harness for Cart-to-Kitchen AI
 * Documents the 12 Dirty Dozen adversarial test cases verified against firestore.rules.
 */
export interface DirtyDozenCase {
  id: number;
  name: string;
  path: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expected: 'PERMISSION_DENIED';
  payloadSummary: string;
}

export const DIRTY_DOZEN_CASES: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Unauthenticated Write',
    path: '/users/userA/groceries/item1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'auth: null',
  },
  {
    id: 2,
    name: 'Unverified Email Spoof',
    path: '/users/userA/groceries/item1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'auth.token.email_verified: false',
  },
  {
    id: 3,
    name: 'Cross-Tenant Profile Read (PII)',
    path: '/users/userA',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'auth.uid: userB',
  },
  {
    id: 4,
    name: 'Cross-Tenant Subcollection List',
    path: '/users/userA/groceries',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'auth.uid: userB',
  },
  {
    id: 5,
    name: 'Identity Spoofing on Create',
    path: '/users/userA/groceries/item1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'userId: userB while auth.uid: userA',
  },
  {
    id: 6,
    name: 'Shadow / Ghost Field Injection',
    path: '/users/userA',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'Includes extra field role: admin',
  },
  {
    id: 7,
    name: 'Path ID Poisoning',
    path: '/users/userA/groceries/bad..id$!',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'Invalid non-alphanumeric ID',
  },
  {
    id: 8,
    name: 'Timestamp Forgery',
    path: '/users/userA/groceries/item1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'createdAt != request.time',
  },
  {
    id: 9,
    name: 'Immutable Field Mutation',
    path: '/users/userA/groceries/item1',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'Modifies userId or createdAt',
  },
  {
    id: 10,
    name: 'Value Poisoning on Update',
    path: '/users/userA/groceries/item1',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'Sets quantity: -10',
  },
  {
    id: 11,
    name: 'Unbounded Array Exhaustion',
    path: '/users/userA/recipes/rec1',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'instructions length > 30',
  },
  {
    id: 12,
    name: 'Consumption Audit Log Tampering',
    path: '/users/userA/foodConsumption/log1',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    payloadSummary: 'Updates outcome after recording',
  },
];
