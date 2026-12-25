import os

def count_mcstructure_files(root_dir='.'):
    total_count = 0
    for dirpath, dirnames, filenames in os.walk(root_dir):
        for file in filenames:
            if file.endswith('.mcstructure'):
                total_count += 1
    return total_count

if __name__ == '__main__':
    count = count_mcstructure_files()
    print(count)