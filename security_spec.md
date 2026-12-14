# NZ STORE Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Storefront Catalog Integrity**: Only verified store admins (`isAdmin()`) may create, update, or delete `/storeConfig/public`, `/packages/{packageId}`, `/products/{productId}`, or `/admins/{adminUid}`. Public visitors may only read active store config, packages, and products.
2. **Order Identity & PII Isolation**:
   - Every `/orders/{orderId}` document MUST be created by a verified signed-in user whose `request.auth.uid == incoming().customerUid`, with initial `status == 'pending'`, empty `adminNote == ''`, and server timestamps `createdAt == request.time && updatedAt == request.time`.
   - Orders contain PII (`customerEmail`, `customerContact`, `accountInfo`). Only the owning customer (`existing().customerUid == request.auth.uid`) or a verified Admin (`isAdmin()`) may `get` or `list` an order.
3. **Terminal State & Action Locking**:
   - Customers cannot self-approve their own orders (`status` cannot be changed to `processing` or `completed` by non-admins).
   - Once an order reaches terminal state (`completed` or `cancelled`), non-admins cannot modify it. Only admins can manage status transitions and `adminNote`.
4. **Volumetric & Key Hardening**:
   - All document IDs must pass `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars).
   - Every string field has strict `.size()` bounds; every write enforces strict `hasAll` + `hasOnly` (on create) or `affectedKeys().hasOnly(...)` (on update).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Fail with PERMISSION_DENIED)
1. **Non-admin price tampering**: Signed-in regular user attempts `update` on `/packages/ff-100` setting `priceUsd: 0.01`.
2. **Unverified admin email spoofing**: Auth token with `email: 'ffyousaaa@gmail.com'` and `email_verified: false` attempts write on `/storeConfig/public`.
3. **Self-assigned admin escalation**: Regular user attempts `create` on `/admins/{theirUid}`.
4. **Order identity spoofing**: User A creates `/orders/NZ-999999` with `customerUid: 'user-B'`.
5. **Pre-approved order shortcutting**: Customer creates `/orders/NZ-123456` with `status: 'completed'`.
6. **Shadow / ghost field injection**: Customer creates `/orders/NZ-123457` including extra field `isPaidVerified: true`.
7. **Timestamp forgery**: Customer creates `/orders/NZ-123458` with client timestamp `createdAt != request.time`.
8. **Cross-customer PII read**: User A attempts `get` on User B's `/orders/order-of-B`.
9. **Blanket order scraping**: Regular user attempts unbounded `list` on `/orders` without scoping to `customerUid == request.auth.uid`.
10. **Customer self-completing order**: User A updates their own order setting `status: 'completed'`.
11. **Document ID poisoning**: Attacker attempts `create` on `/orders/bad$id..with..spaces` or >128 chars.
12. **Resource exhaustion / oversized string**: Attacker attempts `create` on `/orders/NZ-111111` with 200KB `accountInfo` or negative `totalUsd: -50`.
