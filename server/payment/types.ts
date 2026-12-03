import type { PaymentProviderKind, PaymentChannel } from "./registry";

export type AddressSnapshot = {
  version: 1;
  recipientName: string;
  phone: string;
  country: string;
  province: string;
  city: string;
  district: string;
  addressLine: string;
  postalCode: string | null;
};

export type PaymentAddressInput = Omit<AddressSnapshot, "version" | "postalCode"> & {
  postalCode?: string;
};

export type PaymentCreateInput = {
  productId: number;
  productSkuId: number;
  quantity: number;
  paymentProvider: PaymentProviderKind;
  paymentChannel?: PaymentChannel;
  contactType: "EMAIL" | "QQ" | "TELEGRAM" | "OTHER";
  contactValue?: string;
  buyerNote?: string;
  /** Product custom fields { key: value } */
  formValues?: Record<string, string>;
  addressId?: number;
  address?: PaymentAddressInput;
  discountCode?: string;
  /** Soft device id (localStorage UUID). */
  deviceId?: string;
  /** Hard fingerprint hash (canvas/webgl/…). */
  deviceFp?: string;
  currency?: string;
  /** Client idempotency key (16–64 chars); same key within 5 min returns the same order. */
  idempotencyKey?: string;
};

export type PaymentResult = {
  mode: "redirect" | "qr";
  url?: string;
  qrCode?: string;
  paymentOrderNo?: string;
  payableAmount?: number;
};

export type PaymentCreateResult = {
  orderNo: string;
  amount: number;
  paymentStatus: "UNPAID" | "PAID";
  payment: PaymentResult | null;
};

export type PaymentQueryResult = PaymentNotifyResult & {
  provider: PaymentProviderKind;
};

export type PaymentSettlementDetails = {
  receivingWallet?: string;
  providerPayoutAddress?: string;
  providerTxIn?: string;
  providerTxOut?: string;
  receivedAmount?: string;
  receivedCurrency?: string;
  platformFeeAmount?: string;
  netAmount?: string;
  feeCollectionStatus?: string;
  paidAt?: string;
  forced?: boolean;
};

export type PaymentNotifyResult = {
  provider: PaymentProviderKind;
  orderNo?: string;
  paymentOrderNo?: string;
  amount?: number;
  currency?: string;
  status: "PENDING" | "PAID" | "FAILED";
  verified: boolean;
  message: string;
  eventId?: string;
  /** Provider-reported payout metadata; only use after independent settlement verification. */
  settlement?: PaymentSettlementDetails;
};

export type PaymentAdapter = {
  create(input: {
    orderNo: string;
    amount: number;
    subject: string;
    email?: string;
    notifyUrl: string;
    returnUrl: string;
    channel?: PaymentChannel;
    currency?: string;
  }): Promise<PaymentResult>;
  verify(input: {
    payload: Record<string, string>;
    rawBody?: string;
    rawBodyBytes?: Uint8Array;
    headers?: Headers;
  }): Promise<PaymentNotifyResult>;
  query?(input: {
    orderNo: string;
    paymentOrderNo?: string;
    amount: number;
    currency?: string;
  }): Promise<PaymentQueryResult>;
};
