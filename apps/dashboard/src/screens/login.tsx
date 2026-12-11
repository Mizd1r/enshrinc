/* Login (spec 5.1): one button, Privy with email + Solana wallets only. */
import { useState } from 'react'
import { RiArrowRightLine, RiMailLine, RiShieldCheckLine } from '@remixicon/react'
import { Button } from '@/components/base/buttons/button'
import { Modal, ModalBody, ModalHeader } from '@/components/base/modal/modal'
import { Input } from '@/components/base/input/input'
import { useStore } from '@/src/lib/store'
import { Mark } from '@/src/ui/kit'
import { Fluted } from '@/src/ui/glass'

export function AuthFrame({ children, side }: { children: React.ReactNode; side?: React.ReactNode }) {
  return (
    <div className="grid min-h-screen bg-app-ground p-3 lg:grid-cols-[1fr_1.05fr] lg:gap-3">
      <div className="flex flex-col rounded-[36px] bg-app-panel px-6 py-6 sm:px-12">
        <a href="#/home" className="flex items-center gap-2.5 text-app-ink"><Mark className="size-7 text-accent-500" /><span className="font-display text-[24px] font-semibold">Enshrinc</span></a>
        <div className="mx-auto flex w-full max-w-[460px] flex-1 flex-col justify-center py-10">{children}</div>
        <p className="text-caption-1-regular text-text-tertiary">Enshrinc — the first SHRINCS platform on Solana</p>
      </div>
      <div className="relative hidden overflow-hidden rounded-[36px] lg:block">
        <Fluted ribs={20} />
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-[#0a002d]/85 to-transparent" />
        <div className="relative flex h-full flex-col justify-end p-12 text-white">{side}</div>
      </div>
    </div>
  )
}

export default function Login() {
  const { go } = useStore()
  const [privy, setPrivy] = useState(false)
  const [email, setEmail] = useState('')
  return (
    <AuthFrame side={
      <>
        <Mark className="mb-auto mt-10 size-24 self-center text-white/90 drop-shadow-[0_0_40px_rgba(242,232,252,.5)]" />
        <p className="font-display text-[44px] font-semibold leading-[1.05]">A wallet a quantum computer can’t open.</p>
        <p className="mt-4 max-w-md text-headline-regular text-white/80">Withdrawals need a SHRINCS signature made in your browser. Session keys trade, but can never withdraw.</p>
      </>
    }>
      <div className="screen-in">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-100 px-3 py-1 text-caption-1-semibold text-accent-700"><RiShieldCheckLine className="size-4" />Quantum-safe wallet</span>
        <h1 className="font-display mt-5 text-[44px] font-semibold leading-[1.05] tracking-[-0.02em] text-text-primary">Log in</h1>
        <p className="mt-3 text-[19px] text-text-secondary">The first SHRINCS platform on Solana.</p>
        <button onClick={() => setPrivy(true)} className="mt-10 flex h-16 w-full items-center justify-center gap-2 rounded-full bg-accent-500 text-[18px] text-white transition-colors duration-150 hover:bg-accent-600">Log in <RiArrowRightLine className="size-5" /></button>
        <ul className="mt-10 flex flex-col gap-3 text-body-regular text-text-secondary">
          {['Your login only identifies you. Money never moves through it.', 'Your 24 words never leave this browser.', 'Network fees for withdrawals and trades are paid by Enshrinc.'].map(t => (
            <li key={t} className="flex gap-3"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent-500" />{t}</li>
          ))}
        </ul>
      </div>
      <Modal isOpen={privy} onOpenChange={setPrivy} size="sm">
        <ModalHeader title="Log in or sign up" description="Privy · email or a Solana wallet" />
        <ModalBody>
          <form className="flex flex-col gap-3" onSubmit={e => { e.preventDefault(); setPrivy(false); go('onboarding') }}>
            <Input label="Email" value={email} onChange={setEmail} leadingIcon={RiMailLine} placeholder="you@email.com" type="email" />
            <Button type="submit" className="h-11">Continue with email</Button>
            <div className="my-1 flex items-center gap-3 text-caption-1-regular text-text-tertiary"><span className="h-px flex-1 bg-app-line" />or a Solana wallet<span className="h-px flex-1 bg-app-line" /></div>
            {['Phantom', 'Solflare', 'Backpack'].map(w => (
              <button type="button" key={w} onClick={() => { setPrivy(false); go('onboarding') }} className="flex h-12 items-center gap-3 rounded-2xl border border-border-button-default px-4 text-body-medium text-text-primary hover:bg-background-primary-hover">
                <span className="grid size-7 place-items-center rounded-lg bg-app-tray text-caption-1-semibold">{w[0]}</span>{w}
              </button>
            ))}
          </form>
        </ModalBody>
      </Modal>
    </AuthFrame>
  )
}
