export interface PetClick {
  point: {x:number;y:number};
  clientX: number;
  clientY: number;
  at: number;
}

const doubleClickMs = 500;
const doubleClickDistance = 6;

export class PetClicks {
  private press = 0;
  private cancelledThrough = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: {press:number; click:PetClick; touch:()=>void};

  begin() {
    clearTimeout(this.timer);
    return ++this.press;
  }

  cancel() {
    this.reject(this.press);
  }

  reject(press: number) {
    this.cancelledThrough = Math.max(this.cancelledThrough, press);
    if (this.pending && this.pending.press <= press) {
      clearTimeout(this.timer);
      this.pending = undefined;
    }
  }

  accept(press: number, click: PetClick, touch: () => void, open: () => void) {
    if (press <= this.cancelledThrough) return false;
    const first = this.pending;
    if (first) {
      const gap = click.at - first.click.at;
      const close = Math.abs(click.clientX - first.click.clientX) <= doubleClickDistance &&
        Math.abs(click.clientY - first.click.clientY) <= doubleClickDistance;
      if (press === first.press + 1 && gap >= 0 && gap <= doubleClickMs && close) {
        this.reject(press);
        open();
        return true;
      }
      first.touch();
    }
    this.pending = {press,click,touch};
    if (press === this.press) this.timer = setTimeout(() => {
      const pending = this.pending;
      this.pending = undefined;
      pending?.touch();
    }, doubleClickMs);
    return true;
  }
}
