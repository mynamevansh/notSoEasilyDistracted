import { useState, type FormEvent } from 'react'
import '../styles/app.css'
import {
  PING_MESSAGE,
  TARGET_MANAGEMENT_MESSAGE,
  type TargetManagementRequest,
  type TargetManagementResponse,
  type ExtensionResponse,
} from '../types/messages.ts'
import type { AddTargetInput } from '../services/target-management-service.ts'
import { requestTargetPermissionThenAdd } from './target-permission-flow.ts'

const STORAGE_TEST_KEY = 'notSoEasilyDistractedDiagnostic'

function getExtensionChrome(): typeof chrome {
  if (typeof chrome === 'undefined') {
    throw new Error(
      'Chrome extension APIs are unavailable because chrome is undefined. Open the popup from the loaded extension.',
    )
  }

  if (location.protocol !== 'chrome-extension:') {
    throw new Error(
      `Chrome Storage requires an extension page, but this page uses ${location.protocol}. Load dist through chrome://extensions instead of localhost.`,
    )
  }

  if (typeof chrome.storage === 'undefined') {
    throw new Error(
      'Chrome Storage is unavailable because the storage API is missing. Reload the extension and verify the storage permission in its manifest.',
    )
  }

  if (typeof chrome.storage.local === 'undefined') {
    throw new Error(
      'Chrome Storage is unavailable because chrome.storage.local is missing. Reload the extension from the rebuilt dist directory.',
    )
  }

  return chrome
}

async function verifyBackground(): Promise<void> {
  const extensionChrome = getExtensionChrome()
  const response = await extensionChrome.runtime.sendMessage<
    { type: typeof PING_MESSAGE },
    ExtensionResponse
  >({ type: PING_MESSAGE })

  if (!response.ok) {
    throw new Error(response.error)
  }

  if (response.type !== 'PONG') {
    throw new Error('Unexpected background response')
  }
}

async function verifyStorage(): Promise<void> {
  const extensionChrome = getExtensionChrome()
  const expectedValue = `storage-check-${Date.now()}`

  try {
    await extensionChrome.storage.local.set({
      [STORAGE_TEST_KEY]: expectedValue,
    })
    const storedValues =
      await extensionChrome.storage.local.get(STORAGE_TEST_KEY)

    if (storedValues[STORAGE_TEST_KEY] !== expectedValue) {
      throw new Error('Stored value did not match the test value')
    }
  } finally {
    await extensionChrome.storage.local.remove(STORAGE_TEST_KEY)
  }
}

function Popup() {
  const [status, setStatus] = useState('Not checked')
  const [isChecking, setIsChecking] = useState(false)
  const [domains, setDomains] = useState('')
  const [targetName, setTargetName] = useState('')
  const [scope, setScope] = useState<AddTargetInput['scope']>('registrable-domain')
  const [isAddingTarget, setIsAddingTarget] = useState(false)
  const [targetStatus, setTargetStatus] = useState('')

  const addTarget = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const input: AddTargetInput = {
      domains: domains.split(',').map((domain) => domain.trim()),
      scope,
      ...(targetName.trim() ? { name: targetName.trim() } : {}),
    }
    setIsAddingTarget(true)
    setTargetStatus('Requesting access for this target...')
    try {
      if (typeof chrome === 'undefined' || !chrome.permissions) {
        throw new Error('Chrome host permissions are unavailable.')
      }
      const outcome = await requestTargetPermissionThenAdd(
        input,
        (origins) => chrome.permissions.request({ origins }),
        async () => {
          const request: TargetManagementRequest = {
            type: TARGET_MANAGEMENT_MESSAGE,
            operation: 'ADD_TARGET',
            input,
          }
          const response = await chrome.runtime.sendMessage<
            TargetManagementRequest,
            TargetManagementResponse
          >(request)
          if (!response.ok) throw new Error(response.error.message)
        },
      )
      setTargetStatus(outcome === 'added' ? 'Target added.' : 'Permission was not granted; target was not added.')
    } catch (error) {
      setTargetStatus(error instanceof Error ? error.message : 'Target could not be added.')
    } finally {
      setIsAddingTarget(false)
    }
  }

  const runDiagnostics = async () => {
    setIsChecking(true)
    setStatus('Checking background and storage...')

    try {
      await verifyBackground()
      await verifyStorage()
      setStatus('Connected: background PONG and storage read/write succeeded.')
    } catch (error) {
      setStatus(
        `Connection check failed: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      )
    } finally {
      setIsChecking(false)
    }
  }

  return (
    <main className="app-shell popup-shell">
      <section className="app-card">
        <div className="app-kicker">Quick controls</div>
        <h1>notSoEasilyDistracted</h1>
        <p>Your focused workspace is ready.</p>
        <form onSubmit={addTarget}>
          <h2>Add a blocking target</h2>
          <label>
            Domain or domains
            <input
              value={domains}
              onChange={(event) => setDomains(event.target.value)}
              placeholder="example.com"
              required
            />
          </label>
          <label>
            Scope
            <select
              value={scope}
              onChange={(event) => setScope(event.target.value as AddTargetInput['scope'])}
            >
              <option value="hostname">Hostname</option>
              <option value="registrable-domain">Registrable domain</option>
              <option value="service">Service</option>
            </select>
          </label>
          <label>
            Name (optional)
            <input value={targetName} onChange={(event) => setTargetName(event.target.value)} />
          </label>
          <button type="submit" disabled={isAddingTarget}>
            {isAddingTarget ? 'Adding target...' : 'Request access and add target'}
          </button>
          <p role="status">{targetStatus}</p>
        </form>
        <button
          className="diagnostic-button"
          type="button"
          onClick={runDiagnostics}
          disabled={isChecking}
        >
          {isChecking ? 'Checking...' : 'Run connection check'}
        </button>
        <p className="diagnostic-status" role="status">
          {status}
        </p>
      </section>
    </main>
  )
}

export default Popup
