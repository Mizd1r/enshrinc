import { lazy, Suspense } from 'react'
import { Toaster } from '@/components/base/toast/toast'
import { StoreProvider, useStore } from '@/src/lib/store'
import { FlowsProvider } from '@/src/flows/flows'
import { Banners, Footer, Header, MobileTabs, ReviewPanel } from '@/src/ui/shell'
import { Home } from '@/src/screens/home'

const Trade = lazy(() => import('@/src/screens/trade'))
const Keys = lazy(() => import('@/src/screens/keys'))
const History = lazy(() => import('@/src/screens/history'))
const Tier = lazy(() => import('@/src/screens/tier'))
const Security = lazy(() => import('@/src/screens/security'))
const Login = lazy(() => import('@/src/screens/login'))
const Onboarding = lazy(() => import('@/src/screens/onboarding'))
const Launch = lazy(() => import('@/src/screens/launch'))
const Lend = lazy(() => import('@/src/screens/lend'))
const Stealth = lazy(() => import('@/src/screens/stealth'))

function Screen() {
  const { route } = useStore()
  switch (route) {
    case 'trade': return <Trade />
    case 'keys': return <Keys />
    case 'history': return <History />
    case 'tier': return <Tier />
    case 'security': return <Security />
    case 'launch': return <Launch />
    case 'lend': return <Lend />
    case 'stealth': return <Stealth />
    default: return <Home />
  }
}

function Shell() {
  const { route } = useStore()
  if (route === 'login' || route === 'onboarding') {
    return <Suspense>{route === 'login' ? <Login /> : <Onboarding />}<ReviewPanel /></Suspense>
  }
  return (
    <div className="mx-auto min-h-screen max-w-[1680px]">
      <Header />
      <div className="px-3 pt-3 sm:px-8"><Banners /></div>
      <main key={route}>
        <Suspense fallback={<div className="h-[60vh]" />}><Screen /></Suspense>
      </main>
      <Footer />
      <MobileTabs />
      <ReviewPanel />
    </div>
  )
}

export default function App() {
  return (
    <StoreProvider>
      <FlowsProvider>
        <Shell />
        <Toaster />
      </FlowsProvider>
    </StoreProvider>
  )
}
