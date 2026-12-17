"""Exports the sample workbook as JSON (what Google Sheets would show in each cell).

The Node tests load this file instead of the .xlsx, so they run without any spreadsheet library:
    python3 sample-data/export_sample_json.py
"""
import json
import os
from openpyxl import load_workbook

HERE = os.path.dirname(os.path.abspath(__file__))
SOURCE = os.path.join(HERE, 'Sample_Portal_Workbook.xlsx')
TARGET = os.path.join(HERE, 'Sample_Portal_Workbook.json')


def display(value, number_format):
    """Formats a cell roughly the way Google Sheets displays it (only the formats used in the sample)."""
    if value is None:
        return ''
    if isinstance(value, (int, float)):
        if number_format == '$#,##0':
            return '$' + format(round(value), ',')
        if number_format == '#,##0':
            return format(round(value), ',')
        if number_format == '0.0%':
            return f'{value * 100:.1f}%'
        if number_format == '0.0':
            return f'{value:.1f}'
        if number_format == '0.0#':
            text = f'{value:.2f}'.rstrip('0')
            return text + '0' if text.endswith('.') else text
        return str(value)
    return str(value)


def main():
    workbook = load_workbook(SOURCE, data_only=True)  # cached formula results (recalculated at build time)
    data = {
        sheet.title: [[display(c.value, c.number_format) for c in row] for row in sheet.iter_rows()]
        for sheet in workbook.worksheets
    }
    with open(TARGET, 'w', encoding='utf-8') as handle:
        json.dump(data, handle, ensure_ascii=False, indent=1)
    print(f'wrote {TARGET} ({len(data)} tabs)')


if __name__ == '__main__':
    main()
