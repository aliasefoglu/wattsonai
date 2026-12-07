import type { BuildingModel } from '../simulation/building'
import ExploreScene from './ExploreScene'
import { ExploreOverlay } from './ExploreOverlay'

/** "Canlı gəzinti": the walkable scene plus its HTML controls (loaded on demand). */
export default function ExploreView({ m, paused }: { m: BuildingModel; paused: boolean }) {
  return (
    <>
      <ExploreScene m={m} paused={paused} />
      {!paused && <ExploreOverlay m={m} />}
    </>
  )
}
