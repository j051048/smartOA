import { testPaymentCard } from '../../shared/tests/claim-payment-card.mjs'

testPaymentCard(new URL('../src/components/ClaimPayment.vue', import.meta.url), true)
