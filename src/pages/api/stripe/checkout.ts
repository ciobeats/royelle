import type { NextApiRequest, NextApiResponse } from 'next'
import Stripe from 'stripe'
import { createClient } from '@supabase/supabase-js'
import { planPricing } from '../../../lib/plan-pricing'

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY as string, {
  apiVersion: "2026-03-25.dahlia",
});

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL as string,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
  { auth: { persistSession: false, autoRefreshToken: false } }
)

const PRICE_MAP: Record<string, { monthly?: string; yearly?: string }> = {
  starter: {
    monthly: process.env.STRIPE_PRICE_STARTER_MONTHLY,
    yearly: process.env.STRIPE_PRICE_STARTER_YEARLY,
  },
  pro: {
    monthly: process.env.STRIPE_PRICE_PRO_MONTHLY,
    yearly: process.env.STRIPE_PRICE_PRO_YEARLY,
  },
  team: {
    monthly: process.env.STRIPE_PRICE_TEAM_MONTHLY,
    yearly: process.env.STRIPE_PRICE_TEAM_YEARLY,
  },
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' })
  }

  try {
    const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1]
    if (!token) {
      return res.status(401).json({ error: 'Sign in to start checkout.' })
    }

    const { data: { user }, error: authError } = await supabase.auth.getUser(token)
    if (authError || !user?.email) {
      return res.status(401).json({ error: 'Sign in to start checkout.' })
    }

    const { plan, billingCycle } = (req.body ?? {}) as {
      plan?: unknown
      billingCycle?: unknown
    }
    if (
      (plan !== 'starter' && plan !== 'pro' && plan !== 'team') ||
      (billingCycle !== 'monthly' && billingCycle !== 'yearly')
    ) {
      return res.status(400).json({ error: 'Invalid plan or billing cycle.' })
    }

    const priceId = PRICE_MAP[plan]?.[billingCycle]

    if (!priceId) {
      return res.status(400).json({ error: 'Invalid pricing configuration.' })
    }

    // Do not open a Checkout Session that might charge a different price
    // or billing interval than the page advertised.
    const price = await stripe.prices.retrieve(priceId)
    if (
      !price.active || price.currency !== 'usd' ||
      price.unit_amount !== planPricing[plan][billingCycle] ||
      price.recurring?.interval !== (billingCycle === 'monthly' ? 'month' : 'year') ||
      price.recurring.interval_count !== 1
    ) {
      console.error('Stripe price does not match the advertised plan')
      return res.status(503).json({ error: 'That plan price is being verified. Please try again later.' })
    }

    const protocol = process.env.NODE_ENV === 'production' ? 'https' : 'http'
    const host = req.headers.host
    const origin = `${protocol}://${host}`

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer_email: user.email,
      client_reference_id: user.id,
      metadata: { royelle_user_id: user.id, plan, billingCycle },
      subscription_data: {
        metadata: { royelle_user_id: user.id, plan, billingCycle },
      },
      line_items: [
        {
          price: priceId,
          quantity: 1,
        },
      ],
      success_url: `${origin}/dashboard?checkout=success`,
      cancel_url: `${origin}/pricing?checkout=cancelled`,
      allow_promotion_codes: true,
    })

    return res.status(200).json({ url: session.url })
  } catch (error) {
    console.error('Stripe checkout error:', error)
    return res.status(500).json({ error: 'Unable to create checkout session.' })
  }
}