import { useGame } from '../../state/gameStore';
import { ClocksLab } from './ClocksLab';
import { ConsistencyLab } from './ConsistencyLab';
import { CrdtLab } from './CrdtLab';
import { GossipLab } from './GossipLab';
import { KafkaLab } from './KafkaLab';
import { PaxosLab } from './PaxosLab';
import { HashRingLab } from './HashRingLab';
import { LockLab } from './LockLab';
import { QuorumLab } from './QuorumLab';
import { RaftLab } from './RaftLab';
import { StreamLab } from './StreamLab';
import { RateLimitLab } from './RateLimitLab';
import { TransactionsLab } from './TransactionsLab';

const VIEWS: Record<string, () => React.JSX.Element> = {
  raft: RaftLab,
  quorum: QuorumLab,
  hashring: HashRingLab,
  ratelimit: RateLimitLab,
  consistency: ConsistencyLab,
  lock: LockLab,
  clocks: ClocksLab,
  transactions: TransactionsLab,
  kafka: KafkaLab,
  gossip: GossipLab,
  crdt: CrdtLab,
  paxos: PaxosLab,
  stream: StreamLab,
};

export function LabView() {
  const labId = useGame((s) => s.labId);
  const View = labId ? VIEWS[labId] : undefined;
  // Keyed by lab id so switching labs starts each simulation fresh.
  return View ? <View key={labId} /> : <p className="p-6 text-ink-400">Unknown lab.</p>;
}
