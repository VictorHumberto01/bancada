// Mesmas medidas da Desktop Icons NG, para que as posições importadas caiam
// na mesma célula.
export const SIZES = {
    small: {icon: 48, width: 98, height: 98},
    standard: {icon: 64, width: 128, height: 114},
    large: {icon: 96, width: 138, height: 146},
};

const key = (col, row) => `${col},${row}`;

export class Grid {
    constructor(width, height, size, corner) {
        // A folga evita perder uma célula por arredondamento
        this.cols = Math.max(1, Math.floor(width / size.width + 1e-6));
        this.rows = Math.max(1, Math.floor(height / size.height + 1e-6));
        this.cellWidth = width / this.cols;
        this.cellHeight = height / this.rows;
        this._right = corner.endsWith('right');
        this._bottom = corner.startsWith('bottom');
        this._used = new Set();
    }

    clear() {
        this._used.clear();
    }

    point(col, row) {
        return [Math.floor(col * this.cellWidth), Math.floor(row * this.cellHeight)];
    }

    cellAt(x, y) {
        return [
            Math.clamp(Math.floor(x / this.cellWidth), 0, this.cols - 1),
            Math.clamp(Math.floor(y / this.cellHeight), 0, this.rows - 1),
        ];
    }

    fits(col, row, w = 1, h = 1) {
        if (col < 0 || row < 0 || col + w > this.cols || row + h > this.rows)
            return false;
        for (let c = col; c < col + w; c++) {
            for (let r = row; r < row + h; r++) {
                if (this._used.has(key(c, r)))
                    return false;
            }
        }
        return true;
    }

    take(col, row, w = 1, h = 1) {
        for (let c = col; c < col + w; c++) {
            for (let r = row; r < row + h; r++)
                this._used.add(key(c, r));
        }
    }

    // Ocupa toda célula tocada pelo retângulo, em pixels
    takeRect({x, y, w, h}) {
        const [left, top] = this.cellAt(x, y);
        const [right, bottom] = this.cellAt(x + w - 1, y + h - 1);
        this.take(left, top, right - left + 1, bottom - top + 1);
    }

    get free() {
        return this.cols * this.rows - this._used.size;
    }

    // Em colunas, a partir do canto escolhido
    first(opposite = false, w = 1, h = 1) {
        const right = this._right !== opposite;
        for (let i = 0; i <= this.cols - w; i++) {
            const col = right ? this.cols - w - i : i;
            for (let j = 0; j <= this.rows - h; j++) {
                const row = this._bottom ? this.rows - h - j : j;
                if (this.fits(col, row, w, h))
                    return [col, row];
            }
        }
        return null;
    }

    nearest(col, row, w = 1, h = 1) {
        let best = null;
        let distance = Infinity;
        for (let c = 0; c <= this.cols - w; c++) {
            for (let r = 0; r <= this.rows - h; r++) {
                const d = (c - col) ** 2 + (r - row) ** 2;
                if (d < distance && this.fits(c, r, w, h)) {
                    best = [c, r];
                    distance = d;
                }
            }
        }
        return best;
    }
}
