import { Page } from '@/components/frame'
import { Nav, Hero, Proof } from '@/sections/top'
import { Features } from '@/sections/features'
import { How } from '@/sections/how'
import { Inside } from '@/sections/inside'
import { Why } from '@/sections/why'
import { SignaturePaths, SessionKeys, Security } from '@/sections/deep'
import { Tiers, Faq, Cta, Footer } from '@/sections/bottom'

export default function App() {
  return (
    <Page>
      <Nav />
      <main>
        <Hero />
        <Proof />
        <Features />
        <How />
        <Inside />
        <Why />
        {/* new illustrated sections between "testimonials" and pricing */}
        <SignaturePaths />
        <SessionKeys />
        <Security />
        <Tiers />
        <Faq />
        <Cta />
      </main>
      <Footer />
    </Page>
  )
}
