/**
 * Keep order status changes separate from financial refund/exchange processing.
 * Those operations must pass through POST /api/orders/:id/refund.
 */
export function getOrderStatusMutationError(status: string | undefined): string | null {
  if (status === 'refunded' || status === 'exchanged') {
    return 'Refunds and exchanges must use POST /api/orders/:id/refund.';
  }
  return null;
}
