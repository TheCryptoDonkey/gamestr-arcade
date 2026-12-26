import './cabinet.css'
import { createArcadeBridge } from './bridge'
import { mountTester } from './tester'

// The arcade screen decides how to run as it loads, so the bridge must come first.
window.arcade = createArcadeBridge()
mountTester()
void import('../../renderer/src/main')
