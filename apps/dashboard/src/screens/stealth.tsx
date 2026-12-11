/* Stealth (spec 6.3, hidden update): honest copy, one balance, sub-addresses on demand, Pro only. */
import { useState } from 'react'
import { RiArrowDownSLine, RiSpyLine, RiStarSmileLine } from '@remixicon/react'
import { cx } from '@/utils/cx'
import { Switch } from '@/components/base/switch/switch'
import { Button } from '@/components/base/buttons/button'
import { useStore } from '@/src/lib/store'
import { Tray } from '@/src/ui/kit'
import { PageHead } from './trade'
import { SoonChip } from './launch'

const SUBS = ['5tKp…Aq81', 'Hx92…mN4e', 'Qw7r…ZZ0c', 'b3Lm…f9Tt', 'Rr55…kPq2']

export default function Stealth() {
  const { demo, go } = useStore()
  const [on, setOn] = useState(false)
  const [open, setOpen] = useState(false)
  const pro = demo.tier === 'Pro'
  return (
    <div className="screen-in">
      <PageHead title="Stealth" sub="Trade without copy-trade bots following your wallet." right={<SoonChip />} />
      <div className="rounded-t-[36px] bg-app-panel px-3 pb-6 pt-3 sm:px-4 sm:pt-4 lg:rounded-[36px]">
        <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
          <Tray>
            <div className="rounded-[22px] bg-app-tile p-6">
              <div className="flex items-center gap-4">
                <span className={cx('grid size-14 place-items-center rounded-full transition-colors duration-300', on ? 'bg-app-ink text-accent-400' : 'bg-app-tray text-foreground-icon-primary')}><RiSpyLine className="size-7" /></span>
                <div className="flex-1"><p className="text-title-2-medium text-text-primary">Stealth {on ? 'on' : 'off'}</p><p className="text-body-regular text-text-secondary">Applies to all your session-key trades.</p></div>
                <Switch size="lg" isSelected={on} onChange={setOn} isDisabled={!pro} aria-label="Stealth" />
              </div>
              {!pro && (
                <div className="mt-5 flex flex-wrap items-center gap-3 rounded-2xl bg-accent-50 p-4">
                  <RiStarSmileLine className="size-5 text-accent-700" /><span className="flex-1 text-body-regular text-accent-800">Stealth is part of Pro.</span>
                  <Button size="small" onClick={() => go('tier')}>How to get Pro</Button>
                </div>
              )}
            </div>
            <div className="mt-4 rounded-[22px] bg-app-tile p-6">
              <p className="text-headline-medium text-text-primary">What it does, honestly</p>
              <ul className="mt-3 flex flex-col gap-2.5 text-body-regular text-text-secondary">
                <li>Each trade goes out from a new sub-address, so copy-trade bots can’t simply follow your main wallet.</li>
                <li>An analyst who studies the program and where the sub-addresses are funded from can still link them. This is not full anonymity.</li>
                <li>You still see one balance and one history.</li>
              </ul>
            </div>
          </Tray>
          <Tray>
            <div className="rounded-[22px] bg-app-tile p-6">
              <p className="text-body-regular text-text-secondary">Balance</p>
              <p className="num mt-1 text-[40px] leading-[48px] tracking-[-0.03em] text-text-primary">$100,617</p>
              <p className="text-body-regular text-text-tertiary">One total, across your vault and {SUBS.length} sub-addresses.</p>
              <button onClick={() => setOpen(o => !o)} className="mt-5 flex items-center gap-1 text-body-medium text-accent-600">Show sub-addresses <RiArrowDownSLine className={cx('size-4 transition-transform', open && 'rotate-180')} /></button>
              <div className={cx('grid transition-[grid-template-rows] duration-500', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
                <ul className="overflow-hidden">
                  {SUBS.map((s, i) => <li key={s} className="mt-2 flex justify-between rounded-xl bg-app-tray px-3 py-2 font-mono text-body-2-regular text-text-primary"><span>{s}</span><span className="text-text-tertiary">trade #{SUBS.length - i}</span></li>)}
                </ul>
              </div>
            </div>
          </Tray>
        </div>
      </div>
    </div>
  )
}
