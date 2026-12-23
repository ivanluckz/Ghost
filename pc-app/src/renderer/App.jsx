import { useState } from 'react'
import Intro from './screens/Intro.jsx'
import Main from './screens/Main.jsx'

const skipIntro = new URLSearchParams(window.location.search).get('skipIntro')

export default function App() {
  const [stage, setStage] = useState(skipIntro ? 'main' : 'intro') // 'intro' | 'main'

  return (
    <>
      {/* The wallpaper all the glass bends. Outside the shell: the window itself is square on some desktops,
          and with the wallpaper clipped to the shell's round corners the bare page showed in the tips. */}
      <div className="lg-wall" aria-hidden="true">
        <i className="w1" />
        <i className="w2" />
      </div>
      <div className="window-shell">
        <div className="app">
          {stage === 'intro' ? <Intro onComplete={() => setStage('main')} /> : <Main />}
        </div>
      </div>
    </>
  )
}
