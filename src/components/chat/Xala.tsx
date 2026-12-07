import { Mascot } from './Mascot'

/** The assistant avatar used across the app now renders the Qənaətçi robot mascot. */
export function XalaAvatar(props: { size?: number; animated?: boolean; className?: string }) {
  return <Mascot {...props} />
}
