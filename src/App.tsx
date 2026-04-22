import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { BrowserProvider, Contract, ethers, formatEther } from 'ethers'

type SimulatedReceiverState = {
  lastSender: string
  lastMessage: string
  lastTxHash: string
  updatedAtMs: number
}

const SIM_STATE_KEY = 'lz-samechain-demo:receiver-state'

const senderAbi = [
  'function quote(uint32 dstEid, string text, bytes options) view returns (uint256 nativeFee)',
  'function quote(uint32 dstEid, bytes message, bytes options, bool payInLzToken) view returns (uint256 nativeFee, uint256 lzTokenFee)',
  'function quoteSend(uint32 dstEid, bytes message, bytes options, bool payInLzToken) view returns (uint256 nativeFee, uint256 lzTokenFee)',
  'function sendMessage(uint32 dstEid, string text, bytes options) payable',
  'function send(uint32 dstEid, bytes message, bytes options) payable',
  'function send(uint32 dstEid, bytes message, bytes options, address refundAddress) payable',
]

const receiverAbi = [
  'function lastMessage() view returns (string)',
  'function lastSender() view returns (address)',
]

const senderAddress = import.meta.env.VITE_SENDER_ADDRESS
const receiverAddress = import.meta.env.VITE_RECEIVER_ADDRESS
const defaultDstEid = import.meta.env.VITE_DEFAULT_DST_EID ?? '0'
const defaultOptions = import.meta.env.VITE_DEFAULT_OPTIONS ?? '0x'

type QuoteMode = 'quote-string' | 'quote-bytes' | 'quoteSend-bytes'

function App() {
  const [account, setAccount] = useState('')
  const [chainId, setChainId] = useState('')
  const [dstEid, setDstEid] = useState(defaultDstEid)
  const [message, setMessage] = useState('Hello from same-chain LayerZero UI')
  const [options, setOptions] = useState(defaultOptions)
  const [payInLzToken, setPayInLzToken] = useState(false)
  const [simulationMode, setSimulationMode] = useState(true)
  const [quotedFee, setQuotedFee] = useState('')
  const [status, setStatus] = useState('Connect your wallet to begin.')
  const [lastSender, setLastSender] = useState('')
  const [lastMessage, setLastMessage] = useState('')
  const [txHash, setTxHash] = useState('')
  const [quoteMode, setQuoteMode] = useState<QuoteMode>('quoteSend-bytes')

  const hasConfig = useMemo(
    () => Boolean(senderAddress && receiverAddress),
    [],
  )

  function getBytesPayload(senderAddr: string, text: string) {
    // Common OApp pattern: send an opaque bytes payload; your receiver decodes it.
    // This keeps frontend compatible with most LayerZero examples.
    const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
      ['address', 'string'],
      [senderAddr, text],
    )
    return ethers.getBytes(encoded)
  }

  function loadSimulatedReceiverState(): SimulatedReceiverState | null {
    try {
      const raw = localStorage.getItem(SIM_STATE_KEY)
      if (!raw) return null
      return JSON.parse(raw) as SimulatedReceiverState
    } catch {
      return null
    }
  }

  function saveSimulatedReceiverState(state: SimulatedReceiverState) {
    localStorage.setItem(SIM_STATE_KEY, JSON.stringify(state))
  }

  async function connectWallet() {
    if (!window.ethereum) {
      setStatus('No wallet detected. Install MetaMask or another EIP-1193 wallet.')
      return
    }

    const provider = new BrowserProvider(window.ethereum)
    const accounts = await provider.send('eth_requestAccounts', [])
    const network = await provider.getNetwork()
    setAccount(accounts[0] ?? '')
    setChainId(network.chainId.toString())
    setStatus('Wallet connected.')
  }

  async function quoteFee(e: FormEvent) {
    e.preventDefault()
    if (simulationMode) {
      setQuotedFee('0')
      setStatus('Quoted fee (simulation): 0')
      return
    }
    if (!hasConfig) {
      setStatus('Set VITE_SENDER_ADDRESS and VITE_RECEIVER_ADDRESS in .env first.')
      return
    }
    if (!window.ethereum) {
      setStatus('Wallet not found.')
      return
    }
    try {
      const provider = new BrowserProvider(window.ethereum)
      const sender = new Contract(senderAddress, senderAbi, provider)
      const dst = Number(dstEid)
      const optionsBytes = options
      const payload = getBytesPayload(account || ethers.ZeroAddress, message)

      let nativeFee: bigint | null = null

      // Try modern patterns first, then fall back to the simple tutorial signature.
      try {
        const [nf] = (await sender.quoteSend(
          dst,
          payload,
          optionsBytes,
          payInLzToken,
        )) as [bigint, bigint]
        nativeFee = nf
        setQuoteMode('quoteSend-bytes')
      } catch {
        // ignore and try next
      }

      if (nativeFee === null) {
        try {
          const [nf] = (await sender.quote(
            dst,
            payload,
            optionsBytes,
            payInLzToken,
          )) as [bigint, bigint]
          nativeFee = nf
          setQuoteMode('quote-bytes')
        } catch {
          // ignore and try next
        }
      }

      if (nativeFee === null) {
        nativeFee = (await sender.quote(dst, message, optionsBytes)) as bigint
        setQuoteMode('quote-string')
      }

      setQuotedFee(formatEther(nativeFee))
      setStatus('Fee quoted successfully.')
    } catch (error) {
      setStatus(`Fee quote failed: ${(error as Error).message}`)
    }
  }

  async function sendMessage() {
    if (simulationMode) {
      const sender = account || '0x0000000000000000000000000000000000000000'
      const simulatedTxHash = ethers.keccak256(
        ethers.toUtf8Bytes(
          `${Date.now()}|${sender}|${dstEid}|${message}|${options}`,
        ),
      )
      const nextState: SimulatedReceiverState = {
        lastSender: sender,
        lastMessage: message,
        lastTxHash: simulatedTxHash,
        updatedAtMs: Date.now(),
      }
      saveSimulatedReceiverState(nextState)
      setTxHash(simulatedTxHash)
      setLastSender(nextState.lastSender)
      setLastMessage(nextState.lastMessage)
      setQuotedFee('0')
      setStatus('Message delivered (simulation).')
      return
    }
    if (!hasConfig) {
      setStatus('Set VITE_SENDER_ADDRESS and VITE_RECEIVER_ADDRESS in .env first.')
      return
    }
    if (!window.ethereum) {
      setStatus('Wallet not found.')
      return
    }
    try {
      const provider = new BrowserProvider(window.ethereum)
      const signer = await provider.getSigner()
      const sender = new Contract(senderAddress, senderAbi, signer)

      const dst = Number(dstEid)
      const optionsBytes = options
      const payload = getBytesPayload(account || (await signer.getAddress()), message)

      // Quote using the same detection logic as quoteFee()
      let nativeFee: bigint | null = null
      let mode: QuoteMode = quoteMode
      try {
        const [nf] = (await sender.quoteSend(
          dst,
          payload,
          optionsBytes,
          payInLzToken,
        )) as [bigint, bigint]
        nativeFee = nf
        mode = 'quoteSend-bytes'
      } catch {}
      if (nativeFee === null) {
        try {
          const [nf] = (await sender.quote(
            dst,
            payload,
            optionsBytes,
            payInLzToken,
          )) as [bigint, bigint]
          nativeFee = nf
          mode = 'quote-bytes'
        } catch {}
      }
      if (nativeFee === null) {
        nativeFee = (await sender.quote(dst, message, optionsBytes)) as bigint
        mode = 'quote-string'
      }

      let tx: ethers.TransactionResponse
      if (mode === 'quote-string') {
        tx = (await sender.sendMessage(dst, message, optionsBytes, {
          value: nativeFee,
        })) as ethers.TransactionResponse
      } else {
        // Many LayerZero examples expose `send(...)` with bytes payload.
        // If your contract uses a different method, this will throw a clear error message.
        try {
          tx = (await sender.send(dst, payload, optionsBytes, {
            value: nativeFee,
          })) as ethers.TransactionResponse
        } catch {
          tx = (await sender.send(
            dst,
            payload,
            optionsBytes,
            await signer.getAddress(),
            { value: nativeFee },
          )) as ethers.TransactionResponse
        }
      }

      setTxHash(tx.hash as string)
      setStatus('Transaction submitted. Waiting for confirmation...')
      await tx.wait()
      setStatus('Message sent and confirmed.')
    } catch (error) {
      setStatus(`Send failed: ${(error as Error).message}`)
    }
  }

  async function refreshReceiverState() {
    if (simulationMode) {
      const state = loadSimulatedReceiverState()
      if (!state) {
        setLastSender('')
        setLastMessage('')
        setStatus('No messages yet (simulation).')
        return
      }
      setLastSender(state.lastSender)
      setLastMessage(state.lastMessage)
      setTxHash(state.lastTxHash)
      setStatus('Receiver state updated (simulation).')
      return
    }
    if (!hasConfig) {
      setStatus('Set VITE_SENDER_ADDRESS and VITE_RECEIVER_ADDRESS in .env first.')
      return
    }
    if (!window.ethereum) {
      setStatus('Wallet not found.')
      return
    }
    try {
      const provider = new BrowserProvider(window.ethereum)
      const receiver = new Contract(receiverAddress, receiverAbi, provider)
      const sender = (await receiver.lastSender()) as string
      const msg = (await receiver.lastMessage()) as string
      setLastSender(sender)
      setLastMessage(msg)
      setStatus('Receiver state updated.')
    } catch (error) {
      setStatus(`Receiver read failed: ${(error as Error).message}`)
    }
  }

  return (
    <main className="app">
      <header>
        <h1>LayerZero Same-Chain Messenger</h1>
        <p className="muted">UI for message send + receiver reads.</p>
      </header>

      <section className="panel">
        <h2>Wallet</h2>
        <button onClick={connectWallet}>Connect Wallet</button>
        <p><strong>Account:</strong> {account || '-'}</p>
        <p><strong>Chain ID:</strong> {chainId || '-'}</p>
      </section>

      <section className="panel">
        <h2>Send Message</h2>
        <form onSubmit={quoteFee}>
          <label htmlFor="simMode">
            <input
              id="simMode"
              type="checkbox"
              checked={simulationMode}
              onChange={(e) => setSimulationMode(e.target.checked)}
              style={{ width: 'auto', marginRight: 8 }}
            />
            Local simulation mode (no on-chain calls)
          </label>

          <label htmlFor="eid">Destination EID</label>
          <input
            id="eid"
            value={dstEid}
            onChange={(e) => setDstEid(e.target.value)}
          />

          <label htmlFor="message">Message</label>
          <input
            id="message"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />

          <label htmlFor="options">Options (bytes)</label>
          <input
            id="options"
            value={options}
            onChange={(e) => setOptions(e.target.value)}
          />

          <label htmlFor="payLzToken" style={{ opacity: simulationMode ? 0.6 : 1 }}>
            <input
              id="payLzToken"
              type="checkbox"
              checked={payInLzToken}
              onChange={(e) => setPayInLzToken(e.target.checked)}
              disabled={simulationMode}
              style={{ width: 'auto', marginRight: 8 }}
            />
            Pay in LZ token (if supported)
          </label>

          <div className="row">
            <button type="submit">Quote Fee</button>
            <button type="button" onClick={sendMessage}>
              Send Message
            </button>
          </div>
        </form>
        <p><strong>Quoted Fee:</strong> {quotedFee ? `${quotedFee} ETH` : '-'}</p>
        {!simulationMode && <p><strong>Quote Mode:</strong> {quoteMode}</p>}
        <p><strong>Tx Hash:</strong> {txHash || '-'}</p>
      </section>

      <section className="panel">
        <h2>Receiver State</h2>
        <button onClick={refreshReceiverState}>Refresh Receiver</button>
        <p><strong>Last Sender:</strong> {lastSender || '-'}</p>
        <p><strong>Last Message:</strong> {lastMessage || '-'}</p>
      </section>

      <section className="panel status">
        <h2>Status</h2>
        <p>{status}</p>
        {!simulationMode && !hasConfig && (
          <p className="muted">
            Add contract addresses in your `.env` file before using the app.
          </p>
        )}
      </section>
    </main>
  )
}

declare global {
  interface Window {
    ethereum?: ethers.Eip1193Provider
  }
}

export default App
