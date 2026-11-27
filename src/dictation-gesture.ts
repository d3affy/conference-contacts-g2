type Point = {x:number;y:number};
type Bounds = {left:number;top:number;right:number;bottom:number};
const cancelSwipeDistance=72;

export function dictationCancelProgress(startX:number,currentX:number) {
  return Math.max(0,Math.min(1,(startX-currentX)/(2*cancelSwipeDistance)));
}

export function dictationZone(start:Point,point:Point,bounds:Bounds) {
  const dx=point.x-start.x;
  const dy=point.y-start.y;
  if(dy<=-60&&Math.abs(dx)<56)return 'lock';
  if(dx<=-cancelSwipeDistance||point.x<bounds.left-12||point.x>bounds.right+12||point.y<bounds.top-12||point.y>bounds.bottom+12)
    return 'cancel';
  return 'hold';
}
